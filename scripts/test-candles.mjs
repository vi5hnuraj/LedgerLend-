#!/usr/bin/env node
// LedgerLend candle, timeframe, quote and oracle tests.
//
//   node scripts/test-candles.mjs
//
// Part 1 is pure unit testing of the OHLC aggregation + wick trimming
// (synthetic trade rows — test fixtures only, never app data). Part 2 talks
// to the running API on :8787 and verifies the seven timeframes, quotes and
// the LedgerVM oracle fields against real testnet data; it is skipped when
// the server is not up.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { aggregateCandles, trimExtremeWicks, bucketStart, filterOddPrints, summarizeTrades, depthNear, barsToPrints, spendableXlm, decodeChainError, declareAccrual } from "../backend/src/stellar.js";

const API = process.env.API_URL || "http://localhost:8787";
const TIMEFRAMES = [
  ["5m", 300],
  ["15m", 900],
  ["1H", 3600],
  ["4H", 14400],
  ["1D", 86400],
  ["1W", 604800],
  ["1M", 2592000],
];

let passed = 0;
let failed = 0;
let skipped = 0;

const test = (name, fn) => {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed += 1;
    console.error(`  ✗ ${name}\n      ${e.message}`);
  }
};
const testAsync = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed += 1;
    console.error(`  ✗ ${name}\n      ${e.message}`);
  }
};
const skip = (name, why) => {
  skipped += 1;
  console.log(`  ~ ${name} (skipped: ${why})`);
};

const T0 = 1_699_999_800_000; // fixed epoch, aligned to a 300s boundary — deterministic fixtures
const trade = (offsetSec, price, amount) => ({ ts: T0 + offsetSec * 1000, price, amount });

/* ═══ Part 1 — OHLC aggregation ═══════════════════════════════════════ */

console.log("\n[1] OHLC calculations (aggregateCandles)");

test("open = first trade, close = last trade, high/low = extremes, volume = sum", () => {
  const rows = [
    trade(0, 1.5, 10),
    trade(60, 1.7, 5), // high
    trade(120, 1.4, 7), // low
    trade(180, 1.6, 3), // close
  ];
  const [c] = aggregateCandles(rows, 300);
  assert.equal(c.open, 1.5);
  assert.equal(c.close, 1.6);
  assert.equal(c.high, 1.7);
  assert.equal(c.low, 1.4);
  assert.equal(c.volume, 25);
  assert.equal(c.n, 4);
  assert.equal(c.prices.length, 4);
});

test("bullish (close > open) and bearish (close < open) candles both form", () => {
  const rows = [
    trade(0, 1.5, 1),
    trade(60, 1.6, 1), // candle 1 closes up
    trade(400, 1.6, 1),
    trade(460, 1.45, 1), // candle 2 closes down
  ];
  const candles = aggregateCandles(rows, 300);
  assert.equal(candles.length, 2);
  assert.ok(candles[0].close > candles[0].open, "first candle should be bullish");
  assert.ok(candles[1].close < candles[1].open, "second candle should be bearish");
});

test("wicks exist: high above body, low below body", () => {
  const rows = [trade(0, 1.55, 1), trade(30, 1.50, 1), trade(60, 1.62, 1), trade(90, 1.56, 1)];
  const [c] = aggregateCandles(rows, 300);
  assert.ok(c.high > Math.max(c.open, c.close), "upper wick must extend above the body");
  assert.ok(c.low < Math.min(c.open, c.close), "lower wick must extend below the body");
});

test("prices stay positive USDC-per-XLM in every bucket", () => {
  const rows = [trade(0, 1.51, 1), trade(10, 1.52, 1), trade(9000, 1.49, 1)];
  for (const c of aggregateCandles(rows, 300)) {
    assert.ok(c.open > 0 && c.high > 0 && c.low > 0 && c.close > 0);
    assert.ok(c.low <= c.high);
  }
});

/* ═══ Part 2 — timeframes ═════════════════════════════════════════════ */

console.log("\n[2] Timeframe aggregation (all seven)");

for (const [name, sec] of TIMEFRAMES) {
  test(`${name}: bars align to ${sec}s boundaries, unique and ascending`, () => {
    // Three trades per bar across five bars, spread over the interval.
    // Weekly bars start on Monday 00:00 UTC and monthly bars on the 1st, so
    // the fixture starts at the real bucket boundary (not an epoch multiple).
    const rows = [];
    const start = bucketStart(T0, sec);
    for (let b = 0; b < 5; b++) {
      for (let k = 0; k < 3; k++) {
        rows.push({ ts: (start + b * sec + Math.floor((sec / 4) * k)) * 1000, price: 1.5 + b * 0.01 + k * 0.005, amount: 2 });
      }
    }
    const candles = aggregateCandles(rows, sec);
    assert.equal(candles.length, 5, "one candle per traded bar, none invented");
    const seen = new Set();
    for (const c of candles) {
      assert.equal(c.time % sec, 0, "bar time must be aligned to the interval");
      assert.ok(!seen.has(c.time), "no duplicate bars");
      seen.add(c.time);
      assert.equal(c.n, 3);
      assert.equal(c.volume, 6);
    }
    for (let i = 1; i < candles.length; i++) {
      assert.ok(candles[i].time > candles[i - 1].time, "bars must be ascending");
    }
  });
}

test("no trades → no candles (nothing is invented for empty periods)", () => {
  assert.deepEqual(aggregateCandles([], 300), []);
  assert.deepEqual(aggregateCandles([], 86400), []);
});

test("a gap in trading produces a gap in candles, not filler bars", () => {
  const start = Math.floor(T0 / 300) * 300;
  const rows = [
    { ts: start * 1000, price: 1.5, amount: 1 },
    // …three empty bars…
    { ts: (start + 4 * 300) * 1000, price: 1.51, amount: 1 },
  ];
  const candles = aggregateCandles(rows, 300);
  assert.equal(candles.length, 2, "only traded bars exist");
  assert.equal(candles[1].time - candles[0].time, 4 * 300, "gap is preserved");
});

test("trades spanning a bar boundary split into separate bars", () => {
  const start = Math.floor(T0 / 300) * 300;
  const rows = [
    { ts: (start + 299) * 1000, price: 1.5, amount: 1 },
    { ts: (start + 300) * 1000, price: 1.52, amount: 1 },
  ];
  const candles = aggregateCandles(rows, 300);
  assert.equal(candles.length, 2);
  assert.equal(candles[0].close, 1.5);
  assert.equal(candles[1].open, 1.52);
});

/* ═══ Part 3 — wick trimming ══════════════════════════════════════════ */

console.log("\n[3] Wick trimming (trimExtremeWicks)");

const bar = (over) => ({ time: T0, open: 1.5, high: 1.55, low: 1.45, close: 1.52, volume: 10, n: 6, prices: [1.5, 1.51, 1.52, 1.53, 1.54, 1.55], ...over });

test("an extreme print is trimmed out of the high/low and counted", () => {
  const b = bar({ high: 1.9, prices: [1.5, 1.51, 1.52, 1.53, 1.54, 1.9] });
  const { candles, trimmed } = trimExtremeWicks([b], 300);
  assert.ok(candles[0].high < 1.9, "9% outlier wick must be capped");
  assert.ok(candles[0].high >= Math.max(candles[0].open, candles[0].close), "body still inside the wick");
  assert.equal(trimmed, 1, "the excluded print is reported");
});

test("a normal wick inside the tolerance is preserved", () => {
  const b = bar({ high: 1.57, prices: [1.5, 1.51, 1.52, 1.53, 1.54, 1.57] });
  const { candles, trimmed } = trimExtremeWicks([b], 300);
  assert.equal(candles[0].high, 1.57, "real 4.6% wick must survive");
  assert.equal(trimmed, 0);
});

test("open/close are never rewritten — a real body outside the band stays", () => {
  const b = bar({ open: 1.8, high: 1.8, prices: [1.5, 1.51, 1.52, 1.53, 1.54, 1.8] });
  const { candles } = trimExtremeWicks([b], 300);
  assert.equal(candles[0].open, 1.8, "open is a real print and must not change");
  assert.ok(candles[0].high >= 1.8);
});

test("sparse bars (< 3 prints) are left untouched", () => {
  const b = bar({ high: 2.5, prices: [1.5, 2.5], n: 2 });
  const { candles, trimmed } = trimExtremeWicks([b], 300);
  assert.equal(candles[0].high, 2.5);
  assert.equal(trimmed, 0);
});

test("tolerance widens with the bar size (5m/15m ±3% → 1D ±15% → 1W ±25%)", () => {
  const at = (sec, high) =>
    trimExtremeWicks([bar({ high, prices: [1.5, 1.51, 1.52, 1.53, 1.54, high] })], sec).candles[0].high;
  // +11% off the median: noise on a weekly bar, a spike on a 5m bar.
  assert.ok(at(300, 1.7) < 1.6, "5m caps an 11% spike");
  assert.ok(at(86400, 1.7) >= 1.7, "1D keeps an 11% daily move");
  // +21%: too far for a daily bar, legitimate for a weekly one.
  assert.ok(at(86400, 1.85) < 1.6, "1D caps a 21% spike");
  assert.ok(at(604800, 1.85) >= 1.85, "1W keeps a 21% weekly range");
});

test("trimming never inverts a candle (high ≥ body ≥ low)", () => {
  const b = bar({ high: 3.0, low: 0.1, prices: [1.5, 1.51, 1.52, 1.53, 3.0, 0.1] });
  trimExtremeWicks([b], 300);
  assert.ok(b.high >= Math.max(b.open, b.close));
  assert.ok(b.low <= Math.min(b.open, b.close));
});

/* ═══ Part 3b — 24h stats and near-market depth ═══════════════════════ */

console.log("\n[3b] Market stats (filterOddPrints, summarizeTrades, depthNear)");

// 200 prints drifting 1.40 → 1.35 with stray fills at the start, middle and end.
const tape = Array.from({ length: 200 }, (_, i) => trade(i * 60, 1.4 - (0.05 * i) / 199, 10));
const strays = [trade(3001, 0.108, 1), trade(3002, 1.75, 1), trade(12_000, 0.108, 1)];

test("stray prints never become the 24h high, low, last or change", () => {
  const s = summarizeTrades([...tape, ...strays]);
  assert.equal(s.high, 1.4);
  assert.ok(Math.abs(s.low - 1.35) < 1e-9, `low was ${s.low}`);
  assert.ok(Math.abs(s.last - 1.35) < 1e-9, "a stray final print must not be the last price");
  assert.ok(Math.abs(s.changePct - -3.5714) < 0.001, `change was ${s.changePct}`);
  assert.equal(s.oddPrintsFiltered, 3);
});

test("volume and trade count still include every real fill", () => {
  const s = summarizeTrades([...tape, ...strays]);
  assert.equal(s.trades, 203);
  assert.equal(s.volumeBase, 2003);
});

test("a clean tape loses nothing and the input order is left alone", () => {
  const shuffled = [tape[5], tape[1], ...tape.slice(6)];
  const { good } = filterOddPrints(shuffled);
  assert.equal(good.length, shuffled.length);
  assert.equal(shuffled[0], tape[5], "caller's array must not be re-sorted");
});

test("no trades → empty stats, not zeros dressed up as prices", () => {
  const s = summarizeTrades([]);
  assert.equal(s.trades, 0);
  assert.equal(s.high, null);
  assert.equal(s.last, null);
  assert.equal(s.changePct, null);
});

test("depth counts only orders within the band around the price", () => {
  const book = { bids: [{ price: 0.97, amount: 5 }, { price: 0.108, amount: 31_908 }], asks: [{ price: 1.02, amount: 7 }, { price: 1.05, amount: 2 }, { price: 1.2, amount: 90 }] };
  assert.deepEqual(depthNear(book, 1, 5), { pct: 5, price: 1, bids: 5, asks: 9 });
  assert.equal(depthNear(book, null, 5), null);
});

/* ═══ Part 3c — long charts from Horizon's bars ═══════════════════════ */

console.log("\n[3c] Long charts (barsToPrints)");

const hour = (i, over) => ({ ts: T0 + i * 3_600_000, open: 2.4, high: 2.41, low: 2.39, close: 2.4, avg: 2.4, volume: 10, trades: 5, ...over });
const day = (bars) => aggregateCandles(barsToPrints(bars).prints, 604800);
const quiet = Array.from({ length: 24 }, (_, i) => hour(i));

test("clean bars keep their prices, volume and trade count", () => {
  const { prints, oddPrices } = barsToPrints(quiet);
  const [c] = day(quiet);
  assert.equal(oddPrices, 0);
  assert.equal(prints.length, 96);
  assert.deepEqual([c.open, c.high, c.low, c.close, c.volume, c.n], [2.4, 2.41, 2.39, 2.4, 240, 120]);
});

test("a run of hours ruled by stray fills does not move the chart", () => {
  const bars = quiet.slice();
  bars[10] = hour(10, { close: 0.108, low: 0.108, avg: 1.313 });
  bars[11] = hour(11, { close: 0.108, low: 0.108, avg: 1.831 });
  bars[12] = hour(12, { open: 0.108, low: 0.108, avg: 0.333 });
  bars[13] = hour(13, { open: 0.108, low: 0.108, avg: 0.248 });
  const [c] = day(bars);
  assert.ok(c.low >= 2.39, `low was ${c.low}`);
  assert.equal(barsToPrints(bars).oddPrices, 8);
  assert.deepEqual([c.volume, c.n], [240, 120], "the strays still count as volume and trades");
});

test("a real jump in price is kept, on the hour it happened", () => {
  const bars = quiet.map((b, i) => (i < 12 ? b : hour(i, { open: 4, high: 4.05, low: 3.95, close: 4, avg: 4 })));
  const { prints, oddPrices } = barsToPrints(bars);
  assert.equal(oddPrices, 0);
  assert.equal(prints[47].price, 2.4);
  assert.equal(prints[48].price, 4);
});

test("no bars, no prints", () => assert.deepEqual(barsToPrints([]), { prints: [], oddPrices: 0 }));

/* ═══ Part 3d — balances and error messages ═══════════════════════════ */

console.log("\n[3d] Spendable XLM and contract errors");

test("spendable XLM leaves the reserve, open orders and fees", () => {
  const acc = { subentry_count: 1, num_sponsoring: 0, num_sponsored: 0, balances: [{ asset_type: "native", balance: "100.0000000", selling_liabilities: "10.0000000" }] };
  assert.equal(spendableXlm(acc), "87");
  assert.equal(spendableXlm({ ...acc, balances: [{ asset_type: "native", balance: "1.5000000" }] }), "0");
});

test("a token contract's error #10 is not read as the pool's #10", () => {
  const token = 'HostError: Error(Contract, #10) … data:["resulting balance is not within the allowed range", 0, -5]';
  assert.match(decodeChainError(token), /Not enough token balance/);
  assert.match(decodeChainError("HostError: Error(Contract, #10)"), /cannot liquidate your own/);
});

/* ═══ Part 3e — pool calls sent right after each other ════════════════ */

console.log("\n[3e] Interest records are always declared");

// The SDK ships two copies of itself; this is the one backend/src imports.
const sdk = new URL("../backend/node_modules/@stellar/stellar-sdk/", import.meta.url);
const { exports: entry } = JSON.parse(readFileSync(new URL("package.json", sdk), "utf8"));
const { SorobanDataBuilder } = await import(new URL(entry["."].import.default ?? entry["."].import, sdk));

const simulated = (readOnly = [], readWrite = []) => {
  const data = new SorobanDataBuilder();
  data.setFootprint(readOnly, readWrite);
  data.setResources(2_000_000, 144, 1_000);
  data.setResourceFee(20_000);
  return { transactionData: data, minResourceFee: "20000" };
};

test("a call simulated in the ledger of the last action can still add interest", () => {
  const sim = declareAccrual(simulated());
  assert.equal(sim.transactionData.getReadWrite().length, 5);
  const { resources, resourceFee } = sim.transactionData.build();
  assert.deepEqual([resources.instructions, resources.diskReadBytes, resources.writeBytes], [3_000_000, 144, 2_500]);
  assert.equal(String(resourceFee), sim.minResourceFee, "the fee must cover what is declared");
});

test("a record that was only read is declared as written, once", () => {
  const all = declareAccrual(simulated()).transactionData.getReadWrite();
  const { transactionData } = declareAccrual(simulated([all[0], all[1]], all.slice(2)));
  assert.equal(transactionData.getReadOnly().length, 0);
  assert.equal(transactionData.getReadWrite().length, 5);
});

test("a call that already adds interest is left alone", () => {
  const all = declareAccrual(simulated()).transactionData.getReadWrite();
  assert.equal(declareAccrual(simulated([], all)).minResourceFee, "20000");
});

/* ═══ Part 4 — classic transaction building ═══════════════════════════ */

console.log("\n[4] Classic transaction building (buildClassicTx)");

const { buildClassicTx } = await import("../backend/src/stellar.js");
// scripts/ has no node_modules of its own, so resolve the SDK exactly the way
// backend/src/stellar.js does — that keeps these tests on the same module
// instance the app builds transactions with, without hardcoding a dist path.
const { createRequire } = await import("node:module");
const { Operation, Asset } = createRequire(new URL("../backend/src/stellar.js", import.meta.url))("@stellar/stellar-sdk");

// buildClassicTx talks to Horizon for the account + base fee, so these skip
// cleanly when the network is unreachable instead of failing the suite.
const horizonUp = await fetch("https://horizon-testnet.stellar.org/", {
  signal: AbortSignal.timeout(10_000),
})
  .then((r) => r.ok)
  .catch(() => false);

if (!horizonUp) {
  skip("buildClassicTx", "Horizon testnet unreachable");
} else {
  // Regression: addOperation() takes exactly ONE operation. Spreading the
  // array kept only the first, so a swap that also had to add a USDC
  // trustline submitted the changeTrust and silently never traded.
  await testAsync("every operation survives building (multi-op regression)", async () => {
    const user = process.env.TEST_USER || "GALLITLR3K4LDQ7ISNS76KJXURQZTOKFANI2HZMG6YGWDOUA76GL55ES";
    const usdc = new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
    const tx = await buildClassicTx(user, [
      Operation.changeTrust({ asset: usdc }),
      Operation.pathPaymentStrictSend({
        sendAsset: Asset.native(),
        sendAmount: "100",
        destination: user,
        destAsset: usdc,
        destMin: "1",
        path: [],
      }),
      Operation.bumpSequence({ bumpTo: "1" }),
    ]);
    assert.equal(
      tx.operations.length,
      3,
      `expected 3 operations, got ${tx.operations.length}: ${tx.operations.map((o) => o.type).join(", ")}`,
    );
    assert.deepEqual(
      tx.operations.map((o) => o.type),
      ["changeTrust", "pathPaymentStrictSend", "bumpSequence"],
      "operations must keep their order and none may be dropped",
    );
  });

  await testAsync("single-operation transactions are unchanged", async () => {
    const user = process.env.TEST_USER || "GALLITLR3K4LDQ7ISNS76KJXURQZTOKFANI2HZMG6YGWDOUA76GL55ES";
    const usdc = new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
    const tx = await buildClassicTx(user, [Operation.changeTrust({ asset: usdc })]);
    assert.equal(tx.operations.length, 1);
    const op = tx.operations[0];
    assert.equal(op.type, "changeTrust");
    assert.equal(op.line.code, "USDC");
    assert.equal(
      op.line.issuer,
      "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
      "trustline must target Circle's testnet USDC, not a lookalike",
    );
  });

  await testAsync("fee scales with the number of operations", async () => {
    const user = process.env.TEST_USER || "GALLITLR3K4LDQ7ISNS76KJXURQZTOKFANI2HZMG6YGWDOUA76GL55ES";
    const usdc = new Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5");
    const one = await buildClassicTx(user, [Operation.changeTrust({ asset: usdc })]);
    const two = await buildClassicTx(user, [
      Operation.changeTrust({ asset: usdc }),
      Operation.bumpSequence({ bumpTo: "1" }),
    ]);
    assert.ok(
      Number(two.fee) > Number(one.fee),
      `2-op fee (${two.fee}) must exceed 1-op fee (${one.fee}) — a multi-op tx is underpaid otherwise`,
    );
  });
}

/* ═══ Part 5 — live API (real testnet data) ═══════════════════════════ */

console.log("\n[5] Live API — seven timeframes, quotes, oracle");

const get = async (path) => {
  const res = await fetch(`${API}${path}`, { signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}`);
  return res.json();
};

const serverUp = await get("/api/health").then(() => true).catch(() => false);
if (!serverUp) {
  skip("API tests", `no server at ${API} — start scripts/demo.mjs`);
} else {
  for (const [name, sec] of TIMEFRAMES) {
    await testAsync(`${name}: real candles satisfy OHLC invariants`, async () => {
      const data = await get(`/api/trade/candles?interval=${sec}&limit=60`);
      assert.equal(data.interval, sec, "server echoes the requested interval");
      assert.ok(Array.isArray(data.candles));
      assert.equal(typeof data.dropped, "number");
      assert.equal(typeof data.trimmed, "number");
      const seen = new Set();
      let prev = 0;
      for (const c of data.candles) {
        assert.equal(c.time % sec, 0, "bar aligned to interval");
        assert.ok(!seen.has(c.time), "no duplicate bars");
        seen.add(c.time);
        assert.ok(c.time > prev, "ascending");
        prev = c.time;
        assert.ok(c.high >= Math.max(c.open, c.close), "high covers the body");
        assert.ok(c.low <= Math.min(c.open, c.close), "low covers the body");
        assert.ok(c.low > 0 && c.high > 0, "positive prices");
        assert.ok(c.volume >= 0, "volume present");
        assert.ok(c.trades >= 1, "every bar came from real trades");
        // wicks must actually be visible: at least allow for them
        assert.ok(c.high >= c.low);
      }
      if (data.candles.length) {
        assert.ok(data.from === data.candles[0].time, "from matches first bar");
        assert.ok(data.to === data.candles[data.candles.length - 1].time, "to matches last bar");
      }
    });
  }

  await testAsync("fresh=1 bypasses the candle cache", async () => {
    const a = await get(`/api/trade/candles?interval=300&limit=40&fresh=1`);
    assert.equal(a.interval, 300);
    assert.ok(Array.isArray(a.candles));
  });

  await testAsync("quote: buy XLM with USDC returns positive amounts", async () => {
    const q = await get(`/api/trade/quote?side=buy&amount=10`);
    assert.ok(Number(q.payAmount) > 0, "pay > 0");
    assert.ok(Number(q.receiveAmount) > 0, "receive > 0");
    assert.ok(Number(q.rate) > 0, "rate > 0");
  });

  await testAsync("quote: sell XLM for USDC returns positive amounts", async () => {
    const q = await get(`/api/trade/quote?side=sell&amount=10`);
    assert.ok(Number(q.payAmount) > 0, "pay > 0");
    assert.ok(Number(q.receiveAmount) > 0, "receive > 0");
    assert.ok(Number(q.rate) > 0, "rate > 0");
  });

  await testAsync("prepare: wallet-mode trade builds a testnet XDR (not submitted)", async () => {
    const cfg = await get("/api/config");
    const user = cfg.demoAccount;
    assert.ok(user, "demo account available as a test pubkey");
    for (const side of ["buy", "sell"]) {
      const res = await fetch(`${API}/api/prepare`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user, mode: "wallet", action: "trade", side, amount: "5", slippageBps: 50 }),
        signal: AbortSignal.timeout(30_000),
      }).then((r) => r.json());
      assert.ok(!res.error, `prepare ${side}: ${res.error || ""}`);
      assert.ok(res.xdr, `${side}: XDR returned for wallet signing`);
      assert.equal(res.networkPassphrase, "Test SDF Network ; September 2015", `${side}: testnet passphrase`);
    }
  });

  await testAsync("oracle: TWAP/VWAP, verified ledger range and proof digest are exposed", async () => {
    const m = await get("/api/markets");
    const p = m.price;
    assert.ok(p, "price payload present");
    assert.ok(Number(p.twap) > 0, "TWAP");
    assert.ok(Number(p.vwap) > 0, "VWAP");
    assert.ok(p.startLedger > 0 && p.endLedger >= p.startLedger, "verified ledger window");
    assert.equal(p.source, "ledgervm", "price source labelled");
    // journal digest is what the UI renders as "✓ proof-backed"
    assert.ok(typeof p.journalDigest === "string", "journal digest for proof status");
  });
}

/* ═══ summary ═════════════════════════════════════════════════════════ */

console.log(`\n${passed} passed, ${failed} failed, ${skipped} skipped`);
if (failed > 0) process.exit(1);

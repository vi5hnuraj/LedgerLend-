// Stellar testnet helpers: reads from Soroban RPC / Horizon and real transaction
// building + submission for the deployed LedgerLend lending pool and the Stellar DEX.
import crypto from "node:crypto";
import {
  Contract,
  TransactionBuilder,
  scValToNative,
  rpc,
  Horizon,
  Keypair,
  Asset,
  Address,
  Operation,
  xdr,
  nativeToScVal,
} from "@stellar/stellar-sdk";
import { config } from "./config.js";
import { HttpError } from "./errors.js";

export const rpcServer = new rpc.Server(config.rpcUrl, { allowHttp: false });
export const horizon = new Horizon.Server(config.horizonUrl);
export const NETWORK = config.networkPassphrase;
export const XLM_ASSET = Asset.native();
export const USDC_ASSET = new Asset("USDC", config.usdcIssuer);
export const ONE = 10_000_000n; // 7 decimals
export const PRICE_SCALE = 100_000_000_000_000n; // LedgerVM 14-decimal price scale

// Demo account: a real Stellar testnet account. Its key is derived from a
// public seed string and is used ONLY on testnet to sign demo transactions.
const deriveKey = (seed) =>
  Keypair.fromRawEd25519Seed(crypto.createHash("sha256").update(seed).digest());
export const DEMO_KEYPAIR = deriveKey("eqora-demo-account-v1");
export const DEMO_ACCOUNT = DEMO_KEYPAIR.publicKey();

export const bigStr = (v) => {
  if (typeof v === "bigint") return v.toString();
  if (v instanceof Uint8Array || Buffer.isBuffer(v)) return Buffer.from(v).toString("hex");
  if (Array.isArray(v)) return Buffer.from(v).toString("hex");
  return String(v ?? "0");
};

export function parseUnits(value, field = "amount") {
  const s = String(value ?? "").trim();
  if (!/^\d+(\.\d{1,7})?$/.test(s)) {
    throw new HttpError(400, `${field} must be a positive number with up to 7 decimals`);
  }
  const [whole, frac = ""] = s.split(".");
  const v = BigInt(whole) * ONE + BigInt((frac + "0000000").slice(0, 7));
  if (v <= 0n) throw new HttpError(400, `${field} must be greater than 0`);
  return v;
}

export function fmtUnits(v, decimals = 7) {
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const s = abs.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, -decimals);
  const frac = s.slice(-decimals).replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

export const toNum = (units, decimals = 7) => Number(fmtUnits(BigInt(units), decimals));

const scAddr = (a) => new Address(a).toScVal();
const scI128 = (v) => nativeToScVal(BigInt(v), { type: "i128" });
const scAsset = (asset) => xdr.ScVal.scvU32(asset === "XLM" ? 0 : 1);
const scBool = (b) => xdr.ScVal.scvBool(Boolean(b));

/// Simulate a read-only contract call with `method` and return the decoded result.
async function simulateRead(contractId, method, args = [], source = config.admin) {
  if (!source) throw new Error("No source address configured for simulation");
  let account;
  try {
    account = await horizon.loadAccount(source);
  } catch {
    const { Account } = await import("@stellar/stellar-sdk");
    account = new Account(source, "1");
  }
  const tx = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: NETWORK,
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(60)
    .build();
  const sim = await rpcServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(sim.error || "simulation failed");
  }
  if (!sim.result?.retval) throw new Error("empty simulation result");
  return scValToNative(sim.result.retval);
}

// ── LedgerVM + pool reads ───────────────────────────────────────────────────

export async function readLedgerVmPrice() {
  const p = await simulateRead(config.oracleAddress, "fresh_price");
  return {
    twap: bigStr(p.twap),
    vwap: bigStr(p.vwap),
    startMs: bigStr(p.start_ms),
    endMs: bigStr(p.end_ms),
    startLedger: Number(p.start_ledger),
    endLedger: Number(p.end_ledger),
    tradeCount: Number(p.trade_count),
    baseVolume: bigStr(p.base_volume),
    quoteVolume: bigStr(p.quote_volume),
    checkpointId: bigStr(p.checkpoint_id),
    journalDigest: bigStr(p.journal_digest),
    acceptedAt: Number(p.accepted_at),
  };
}

export async function readPoolPrice() {
  if (!config.poolAddress) return null;
  const p = await simulateRead(config.poolAddress, "price");
  return {
    xlmPrice: bigStr(p.xlm_price),
    xlmTwap: bigStr(p.xlm_twap),
    xlmVwap: bigStr(p.xlm_vwap),
    oracle: bigStr(p.oracle),
    journalDigest: bigStr(p.journal_digest),
    acceptedAt: Number(p.accepted_at),
    startLedger: Number(p.start_ledger),
    endLedger: Number(p.end_ledger),
  };
}

export async function readPoolReserves() {
  if (!config.poolAddress) return null;
  const r = await simulateRead(config.poolAddress, "reserves");
  return r.map((x) => ({
    symbol: String(x.symbol),
    token: bigStr(x.token),
    totalSupplied: bigStr(x.total_supplied),
    totalBorrowed: bigStr(x.total_borrowed),
    supplyAprBps: Number(x.supply_apr_bps),
    borrowAprBps: Number(x.borrow_apr_bps),
    ltvBps: Number(x.ltv_bps),
    liqThresholdBps: Number(x.liq_threshold_bps),
    liqBonusBps: Number(x.liq_bonus_bps),
    collateralOnly: Boolean(x.collateral_only),
  }));
}

export async function readPoolAccount(user) {
  const a = await simulateRead(config.poolAddress, "account", [scAddr(user)]);
  return {
    xlmSupplied: bigStr(a.xlm_supplied),
    usdcSupplied: bigStr(a.usdc_supplied),
    xlmCollateral: Boolean(a.xlm_collateral),
    usdcCollateral: Boolean(a.usdc_collateral),
    collateralValue: bigStr(a.collateral_value),
    weightedCollateral: bigStr(a.weighted_collateral),
    debt: bigStr(a.debt),
    borrowPower: bigStr(a.borrow_power),
    health: bigStr(a.health),
  };
}

/// XLM an account can actually send. Stellar locks 0.5 XLM for the account twice
/// and once for each thing it holds, such as the USDC trustline; 1 XLM more is
/// left for fees, and room for a USDC trustline a swap may have to add.
export function spendableXlm(acc) {
  const native = acc.balances.find((b) => b.asset_type === "native");
  if (!native) return "0";
  const entries = 2 + (acc.subentry_count || 0) + (acc.num_sponsoring || 0) - (acc.num_sponsored || 0);
  const locked = BigInt(entries + 3) * 5_000_000n + parseBalance(native.selling_liabilities);
  const free = parseBalance(native.balance) - locked;
  return free > 0n ? fmtUnits(free) : "0";
}
const parseBalance = (v) => BigInt(String(v || "0").replace(".", ""));

/// Real wallet balances from Horizon: native testnet XLM + Circle testnet USDC.
export async function readWalletBalances(address) {
  try {
    const acc = await horizon.loadAccount(address);
    const xlm = acc.balances.find((b) => b.asset_type === "native");
    const usdc = acc.balances.find(
      (b) => b.asset_type !== "native" && b.asset_code === "USDC" && b.asset_issuer === config.usdcIssuer
    );
    return {
      xlm: xlm ? xlm.balance : "0",
      xlmSpendable: spendableXlm(acc),
      usdc: usdc ? usdc.balance : "0",
      exists: true,
      usdcTrustline: Boolean(usdc),
    };
  } catch {
    return { xlm: "0", xlmSpendable: "0", usdc: "0", exists: false, usdcTrustline: false };
  }
}

export const notEnoughXlm = (w) =>
  `Not enough XLM in your wallet (you can use ${Number(w.xlmSpendable).toFixed(4)} XLM; the rest covers Stellar's reserve and fees).`;

/// Fund a new testnet account with real testnet XLM from Friendbot.
export async function fundWithFriendbot(address) {
  const res = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(address)}`, {
    signal: AbortSignal.timeout(25_000),
  });
  let body = null;
  try {
    body = await res.json();
  } catch { /* ignore */ }
  if (res.ok) return { ok: true, hash: body?.hash || null, ledger: body?.ledger || null };
  if (res.status === 400) return { ok: false, exists: true };
  return { ok: false, error: body?.detail || `friendbot HTTP ${res.status}` };
}

// ── Error decoding ──────────────────────────────────────────────────────────

const CONTRACT_ERRORS = {
  1: "Pool is not initialized",
  2: "Not authorized for this action",
  3: "Amount must be greater than 0",
  4: "Insufficient balance",
  5: "Insufficient collateral for this action (over the borrow limit or unsafe health)",
  6: "Pool does not have enough liquidity right now",
  7: "Account is healthy — it cannot be liquidated",
  8: "You have no USDC debt to repay",
  9: "LedgerVM proof-verified price is unavailable or stale",
  10: "You cannot liquidate your own account",
  11: "Invalid address",
};

export function decodeChainError(msg) {
  const s = String(msg || "");
  // The token contract numbers its errors too, and its #10 means "balance too
  // low". Look for its wording before reading the number as one of the pool's.
  if (/resulting balance is not within the allowed range|balance is not sufficient/i.test(s)) {
    return "Not enough token balance in your wallet";
  }
  const m = /Error\(Contract, #(\d+)\)/.exec(s);
  if (m && CONTRACT_ERRORS[Number(m[1])]) return CONTRACT_ERRORS[Number(m[1])];
  if (/trustline/i.test(s)) return "USDC trustline is missing. Enable USDC first.";
  if (/balance is not sufficient|insufficient balance|underfunded/i.test(s)) {
    return "Not enough token balance in your wallet";
  }
  return s.replace(/\s+/g, " ").slice(0, 200) || "Transaction simulation failed";
}

function decodeHorizonError(e) {
  const codes = e?.response?.data?.extras?.result_codes;
  if (codes) {
    const op = codes.operations?.[0] || codes.transaction;
    const map = {
      op_underfunded: "Not enough balance in your wallet for this operation",
      op_no_trust: "USDC trustline is missing. Enable USDC first.",
      op_no_destination: "Destination account does not exist",
      op_too_few_offers: "Not enough DEX liquidity for this trade right now",
      op_cross_self: "Trade is blocked by another open order of yours",
      op_over_source_max: "Price moved past the slippage limit. Try again.",
      op_src_no_trust: "USDC trustline is missing. Enable USDC first.",
      tx_bad_auth: "Transaction signature is missing or invalid",
      tx_bad_seq: "Account sequence changed. Try again.",
      tx_insufficient_fee: "Network fee too low. Try again.",
    };
    return map[op] || `Transaction failed (${op || "unknown error"})`;
  }
  return e?.message || String(e);
}

// ── Transaction builders ────────────────────────────────────────────────────

export async function loadAccount(address) {
  try {
    return await horizon.loadAccount(address);
  } catch (e) {
    if (e?.response?.status === 404) {
      throw new HttpError(
        400,
        "This account is not on Stellar testnet yet. Use 'Get testnet XLM' to fund it with Friendbot first."
      );
    }
    throw new HttpError(502, "Stellar Horizon is not reachable right now");
  }
}

// What the pool's accrue() writes when it adds interest.
const ACCRUAL_KEYS = [
  new Contract(config.poolAddress).getFootprint(), // holds LastAccrual
  ...["TotalDebt", "TotalUsdc", "BorrowIndex", "UsdcIndex"].map((name) =>
    xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: new Address(config.poolAddress).toScAddress(),
        key: xdr.ScVal.scvVec([nativeToScVal(name, { type: "symbol" })]),
        durability: xdr.ContractDataDurability.persistent,
      })
    )
  ),
];
const ACCRUAL_COST = { instructions: 1_000_000, writeBytes: 1_500, fee: 100_000 }; // what is not used is refunded

/// The pool adds interest once per ledger. A call simulated in the ledger of
/// the last pool action skips that step, so its footprint lacks the records
/// the step needs, and the call fails when it lands a ledger later. Declare
/// them always. Changes `sim` and returns it.
export function declareAccrual(sim) {
  const data = sim.transactionData;
  const id = (key) => key.toXDR("base64");
  const written = new Set(data.getReadWrite().map(id));
  const missing = ACCRUAL_KEYS.filter((key) => !written.has(id(key)));
  if (missing.length === 0) return sim;

  const moved = new Set(missing.map(id));
  data.setFootprint(
    data.getReadOnly().filter((key) => !moved.has(id(key))),
    [...data.getReadWrite(), ...missing]
  );
  const built = data.build();
  const { instructions, diskReadBytes, writeBytes } = built.resources;
  const fee = Number(sim.minResourceFee) + ACCRUAL_COST.fee;
  data.setResources(instructions + ACCRUAL_COST.instructions, diskReadBytes, writeBytes + ACCRUAL_COST.writeBytes);
  data.setResourceFee(fee);
  sim.minResourceFee = String(fee);
  return sim;
}

/// Build + simulate + assemble a call to the LedgerLend lending pool contract.
export async function buildContractCallTx(user, method, args) {
  const account = await loadAccount(user);
  let tx = new TransactionBuilder(account, {
    fee: "1000000",
    networkPassphrase: NETWORK,
  })
    .addOperation(new Contract(config.poolAddress).call(method, ...args))
    .setTimeout(120)
    .build();
  let sim;
  try {
    sim = await rpcServer.simulateTransaction(tx);
  } catch (e) {
    throw new HttpError(502, `Soroban simulation failed: ${String(e.message || e).slice(0, 160)}`);
  }
  if (rpc.Api.isSimulationError(sim)) {
    throw new HttpError(400, decodeChainError(sim.error));
  }
  tx = rpc.assembleTransaction(tx, declareAccrual(sim)).build();
  return tx;
}

/// Build a classic Stellar transaction (changeTrust, path payments).
export async function buildClassicTx(user, operations) {
  const account = await loadAccount(user);
  let base = 100;
  try {
    base = await horizon.fetchBaseFee();
  } catch { /* default */ }
  const fee = String(Math.max(100, base) * operations.length * 2);
  const builder = new TransactionBuilder(account, { fee, networkPassphrase: NETWORK });
  // addOperation() takes exactly ONE operation — spreading the array here
  // would silently keep the first and drop the rest, so a swap that also has
  // to add a trustline would submit only the changeTrust and never trade.
  for (const op of operations) builder.addOperation(op);
  return builder.setTimeout(180).build();
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/// Submit a signed transaction: Horizon for classic ops, Soroban RPC for contract calls.
export async function submitTx(tx) {
  const isSoroban = (tx.operations || []).some((o) => o.type === "invokeHostFunction");
  if (!isSoroban) {
    try {
      const r = await horizon.submitTransaction(tx);
      return { hash: r.hash, status: "SUCCESS", ledger: r.ledger_attr };
    } catch (e) {
      throw new HttpError(400, decodeHorizonError(e));
    }
  }
  let sent;
  try {
    sent = await rpcServer.sendTransaction(tx);
  } catch (e) {
    throw new HttpError(502, `Could not submit to Soroban RPC: ${String(e.message || e).slice(0, 160)}`);
  }
  if (sent.status === "ERROR") {
    const detail = sent.errorResult ? String(sent.errorResult) : "";
    throw new HttpError(400, decodeChainError(detail) || "Transaction rejected by Soroban RPC");
  }
  const hash = sent.hash;
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    let t;
    try {
      t = await rpcServer.getTransaction(hash);
    } catch { continue; }
    if (t.status === "SUCCESS") return { hash, status: "SUCCESS", ledger: t.ledger };
    if (t.status === "FAILED") {
      throw new HttpError(400, `Transaction failed on chain (hash ${hash}). No state changed.`);
    }
  }
  return { hash, status: "PENDING", ledger: null };
}

// ── Stellar DEX (real testnet XLM/USDC market) ──────────────────────────────

/// Order book for native XLM vs Circle testnet USDC (prices in USDC per XLM).
export async function readOrderBook(limit = 40) {
  const url =
    `${config.horizonUrl}/order_book?selling_asset_type=native` +
    `&buying_asset_type=credit_alphanum4&buying_asset_code=USDC` +
    `&buying_asset_issuer=${config.usdcIssuer}&limit=${limit}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new HttpError(502, "Horizon order book is not reachable right now");
  const d = await res.json();
  return {
    bids: (d.bids || []).map((b) => ({ price: Number(b.price), amount: Number(b.amount) })),
    asks: (d.asks || []).map((a) => ({ price: Number(a.price), amount: Number(a.amount) })),
  };
}

export async function readRecentTrades(limit = 20) {
  try {
    const tr = await horizon
      .trades()
      .forAssetPair(XLM_ASSET, USDC_ASSET)
      .limit(limit)
      .order("desc")
      .call();
    return tr.records.map((r) => ({
      price: Number(r.counter_amount) / Number(r.base_amount),
      baseAmount: Number(r.base_amount),
      counterAmount: Number(r.counter_amount),
      ts: Date.parse(r.ledger_close_time),
      hash: r.transaction_hash,
    }));
  } catch {
    return [];
  }
}

// ── OHLC candles from Stellar DEX trades ────────────────────────────────────

const TRADES_URL =
  `${config.horizonUrl}/trades?base_asset_type=native` +
  `&counter_asset_type=credit_alphanum4&counter_asset_code=USDC` +
  `&counter_asset_issuer=${config.usdcIssuer}`;

// ── deep trade store ──────────────────────────────────────────────────────
// Every trade of the last days, for the short charts and the 24h stats. Paging
// Horizon takes dozens of requests, so the trades are kept: newest pages are
// re-checked for live prints, and older pages are loaded only as far back as a
// chart has asked for. Longer charts use Horizon's own bars, further down.
const tradeStore = {
  rows: [], // ascending by close time
  keys: new Set(), // Horizon paging tokens — dedup across overlapping pages
  deepCursor: null, // paging token of the oldest page fetched so far
  done: false, // reached the first trade ever
  busy: false, // a drain is in flight
};

const tradePageUrl = (cursor) =>
  `${TRADES_URL}&limit=200&order=desc${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;

function absorbTrades(recs) {
  let added = 0;
  for (const r of recs) {
    if (tradeStore.keys.has(r.paging_token)) continue;
    const base = Number(r.base_amount);
    const counter = Number(r.counter_amount);
    if (!(base > 0) || !(counter > 0)) continue;
    tradeStore.keys.add(r.paging_token);
    tradeStore.rows.push({ ts: Date.parse(r.ledger_close_time), price: counter / base, amount: base });
    added += 1;
  }
  if (added) tradeStore.rows.sort((a, b) => a.ts - b.ts);
  return added;
}

/// Pull the newest page(s) so live prints show up without disturbing the
/// deep cursor. Never blocks a candle request for more than one round trip.
async function refreshNewestTrades() {
  try {
    const res = await fetch(tradePageUrl(null), { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return;
    const d = await res.json();
    absorbTrades(d?._embedded?.records || []);
  } catch {
    /* transient — the next refresh retries */
  }
}

/// Drain older history under a page/time budget. Returns when the budget is
/// spent, the beginning of history is reached, or Horizon hiccups (the next
/// call resumes from `deepCursor`).
async function drainTradeStore({ pages = 5, ms = 8000, gapMs = 60 } = {}) {
  if (tradeStore.busy || tradeStore.done) return;
  tradeStore.busy = true;
  const t0 = Date.now();
  try {
    let n = 0;
    while (n < pages && Date.now() - t0 < ms) {
      let d;
      try {
        const res = await fetch(tradePageUrl(tradeStore.deepCursor), { signal: AbortSignal.timeout(20_000) });
        if (!res.ok) return; // transient — resume on the next call
        d = await res.json();
      } catch {
        return;
      }
      const recs = d?._embedded?.records || [];
      absorbTrades(recs);
      n += 1;
      if (recs.length) tradeStore.deepCursor = recs[recs.length - 1].paging_token;
      if (recs.length < 200) { tradeStore.done = true; break; }
      if (n < pages) await new Promise((r) => setTimeout(r, gapMs));
    }
  } finally {
    tradeStore.busy = false;
  }
}

const reachesBackTo = (cutoff) => tradeStore.done || Boolean(tradeStore.rows[0] && tradeStore.rows[0].ts <= cutoff);

/// Load history back to `cutoff`, for at most `ms`. Opening the page asks for
/// the chart and the market stats together, so when another request is already
/// loading, wait for it instead of answering with a half-filled chart.
async function fillBackTo(cutoff, ms = 5000) {
  const until = Date.now() + ms;
  let stalled = 0; // Horizon hiccups: give up early and let the next poll retry
  while (!reachesBackTo(cutoff) && stalled < 3 && Date.now() < until) {
    const before = tradeStore.deepCursor;
    if (tradeStore.busy) await sleep(50);
    else {
      await drainTradeStore({ pages: 4, ms: until - Date.now(), gapMs: 20 });
      stalled = tradeStore.deepCursor === before ? stalled + 1 : 0;
    }
  }
}

let backgroundDrain = null;
let drainTarget = Infinity; // the furthest back any request has needed
/// If a request ran out of time, finish loading what it needed in the background.
function keepDrainingTradeStore(cutoff) {
  drainTarget = Math.min(drainTarget, cutoff);
  if (reachesBackTo(drainTarget) || backgroundDrain) return;
  backgroundDrain = (async () => {
    while (!reachesBackTo(drainTarget)) {
      await drainTradeStore({ pages: 10, ms: 20_000, gapMs: 120 });
      await new Promise((r) => setTimeout(r, 700));
    }
  })()
    .catch(() => {})
    .finally(() => { backgroundDrain = null; });
}

/// The background fill in progress, or null. A hosted function is paused once it
/// has answered, so its host needs this to let the fill finish first.
export const pendingBackgroundWork = () => backgroundDrain;

// ── Horizon's own bars, for the long charts ─────────────────────────────────
// A 1W chart covers more than 100 000 trades. Reading them one by one takes
// minutes, and a hosted function starts empty every time, so charts of an hour
// and up are built from the 15-minute and hourly bars Horizon keeps ready.

const BARS_URL = TRADES_URL.replace("/trades?", "/trade_aggregations?");
const BARS_PER_PAGE = 200; // the most Horizon returns at once
const BAR_PAGES_AT_ONCE = 8;
const LONG_CHART = 3600;
const sourceBarSec = (sec) => (sec >= 86_400 ? 3600 : 900);

async function askHorizon(url) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(8_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json())._embedded.records;
    } catch {
      // Half a chart would look like a real one, so give up with an error.
      if (attempt === 3) throw new HttpError(503, "Stellar's trade history is not answering right now. Try again in a moment.");
      await sleep(300 * attempt);
    }
  }
}

const finishedPages = new Map(); // pages whose time has passed never change
async function readBarPage(barSec, start) {
  const key = `${barSec}:${start}`;
  if (finishedPages.has(key)) return finishedPages.get(key);
  const end = start + barSec * BARS_PER_PAGE;
  const finished = Date.now() / 1000 > end + 60;
  const records = await askHorizon(
    `${BARS_URL}&resolution=${barSec * 1000}&start_time=${start * 1000}&end_time=${end * 1000}&order=asc&limit=${BARS_PER_PAGE}`
  );
  const bars = records.map((r) => ({
    ts: Number(r.timestamp),
    open: Number(r.open),
    high: Number(r.high),
    low: Number(r.low),
    close: Number(r.close),
    avg: Number(r.avg),
    volume: Number(r.base_volume),
    trades: Number(r.trade_count),
  }));
  if (finished) finishedPages.set(key, bars);
  return bars;
}

let firstTradeSec = null;
async function readBars(barSec, fromSec) {
  if (firstTradeSec == null) {
    const [first] = await askHorizon(`${TRADES_URL}&order=asc&limit=1`);
    if (!first) return [];
    firstTradeSec = Date.parse(first.ledger_close_time) / 1000;
  }
  const span = barSec * BARS_PER_PAGE;
  const starts = [];
  for (let s = Math.floor(Math.max(fromSec, firstTradeSec) / span) * span; s * 1000 <= Date.now(); s += span) starts.push(s);
  const pages = [];
  for (let i = 0; i < starts.length; i += BAR_PAGES_AT_ONCE) {
    pages.push(...(await Promise.all(starts.slice(i, i + BAR_PAGES_AT_ONCE).map((s) => readBarPage(barSec, s)))));
  }
  return pages.flat().filter((b) => b.ts >= fromSec * 1000);
}

/// Turn Horizon's bars into prints for aggregateCandles. A stray fill far from
/// the market can be a bar's open, high, low or close, so each of them is
/// compared with the median of the nine bars around it, and one that is more
/// than 10% away is left out. Nine, because strays can outnumber the real trades
/// for hours; centred, so a real jump in price is kept. Volume and trade counts cover every real fill.
/// Pure function.
export function barsToPrints(bars) {
  const prints = [];
  let oddPrices = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const around = median(bars.slice(Math.max(0, i - 4), i + 5).flatMap((x) => [x.open, x.close, x.avg]));
    const fits = (p) => Math.abs(p / around - 1) <= LEVEL_TOL;
    oddPrices += [b.open, b.high, b.low, b.close].filter((p) => !fits(p)).length;
    const middle = fits(b.avg) ? b.avg : around;
    const open = fits(b.open) ? b.open : middle;
    const close = fits(b.close) ? b.close : middle;
    const range = [b.high, b.low].filter(fits);
    for (const price of [open, ...range, close]) prints.push({ ts: b.ts, price, amount: 0, n: 0 });
    Object.assign(prints[prints.length - 1], { amount: b.volume, n: b.trades });
  }
  return { prints, oddPrices };
}

/// The prints behind a chart, with what was left out of them.
async function readPrints(sec, target) {
  if (sec >= LONG_CHART) {
    const barSec = sourceBarSec(sec);
    const bars = await readBars(barSec, bucketStart(Date.now(), sec) - (target - 1) * sec);
    const { prints, oddPrices } = barsToPrints(bars);
    const trades = bars.reduce((sum, b) => sum + b.trades, 0);
    return {
      good: prints,
      trades,
      dropped: oddPrices,
      quality: { windowTrades: trades, sourceBars: bars.length, sourceBarMinutes: barSec / 60, oddPrintsFiltered: oddPrices },
    };
  }

  const cutoff = Date.now() - target * sec * 1000;
  await refreshNewestTrades();
  // Wait for the history this chart needs, then finish it in the background if
  // it took too long.
  await fillBackTo(cutoff);
  keepDrainingTradeStore(cutoff);
  const rows = tradeStore.rows.filter((r) => r.ts >= cutoff);
  const { good, levelFiltered, spikeFiltered } = rows.length ? filterOddPrints(rows) : { good: [], levelFiltered: 0, spikeFiltered: 0 };
  const dropped = rows.length - good.length;
  return {
    good,
    trades: good.length,
    dropped,
    quality: {
      windowTrades: rows.length,
      usedTrades: good.length,
      oddPrintsFiltered: dropped,
      levelFiltered,
      spikeFiltered,
      spikeTolerancePct: SPIKE_TOL * 100,
      levelWindow: LEVEL_K,
      levelRerun: LEVEL_RERUN,
    },
  };
}

/// Aggregate real XLM/USDC DEX trades into OHLC candles for the trade chart.
/// `intervalSec` is the bucket size (300 … 2 592 000 for 5m … 1M).
export async function readCandles(intervalSec, target = 160) {
  const sec = Math.max(60, Math.floor(Number(intervalSec) || 300));
  const { good, trades, dropped, quality } = await readPrints(sec, target);

  // Genuine OHLCV from the accepted fills. These values are never rewritten.
  const candles = aggregateCandles(good, sec);

  // Pass 4 — wick display bounds. A market order walking the thin testnet book
  // can genuinely fill 9% away from its bucket's level. The trade is real: it
  // stays in the candle's body, in volume and in the real high/low sent to the
  // client. For the chart only, wicks are clipped to nearby prints so one fill
  // cannot flatten every other candle. The clipped bounds are returned as
  // plotHigh/plotLow and the real high/low stay in high/low, so nothing is
  // changed silently.
  const plotInput = candles.map((c) => ({ ...c, prices: c.prices.slice() }));
  const { candles: plotCandles, trimmed } = trimExtremeWicks(plotInput, sec);
  let wickClippedCandles = 0;
  const round = (v) => Number(v.toFixed(6));
  const outCandles = candles.map((c, i) => {
    const p = plotCandles[i];
    const clipped = (p.wickTrimmed || 0) > 0;
    if (clipped) wickClippedCandles += 1;
    return {
      time: c.time,
      open: round(c.open),
      high: round(c.high),
      low: round(c.low),
      close: round(c.close),
      volume: round(c.volume),
      trades: c.n,
      plotHigh: round(p.high),
      plotLow: round(p.low),
      wickTrimmed: p.wickTrimmed || 0,
    };
  });
  return {
    interval: sec,
    candles: outCandles,
    trades,
    dropped,
    trimmed,
    dataQuality: {
      ...quality,
      extremeWickPrints: trimmed,
      wickClippedCandles,
      wickTolerancePct: Number((wickTolerance(sec) * 100).toFixed(2)),
      levelTolerancePct: LEVEL_TOL * 100,
    },
    from: outCandles[0]?.time ?? null,
    to: outCandles[outCandles.length - 1]?.time ?? null,
  };
}

const LEVEL_TOL = 0.1; // ±10% from the accepted-print anchor
const LEVEL_K = 101; // anchor = median of the last 101 accepted prints
const LEVEL_RERUN = 150; // sustained shift, not a bad cluster
const SPIKE_TOL = 0.06; // ±6% around the neighbour midpoint

const median = (values) => {
  const s = values.slice().sort((a, b) => a - b);
  return s[s.length >> 1];
};

/// Testnet order flow contains stray prints far from the market — a burst of
/// fills at 0.7x the real price, or a single print 8% off the tape. They are
/// genuine trades, but one of them stretches the chart's price scale until
/// every real candle collapses into a flat line.
///
/// Two passes, because the bad data comes in two shapes:
///   1. Level filter — a print more than 10% away from the median of the last
///      101 *accepted* prints is dropped. Anchoring on accepted prints only
///      means a 60-trade bad burst can never drag the anchor onto its own
///      level, while a real trend still tracks because the anchor follows it.
///      150 rejections in a row means the market genuinely moved: re-anchor
///      and accept them rather than losing the rest of the window.
///   2. Spike filter — a print more than 6% from the midpoint of its two
///      neighbours is a spike-and-revert, i.e. a bad fill. A one-way move
///      sits *at* that midpoint, so trends are never touched.
///
/// Takes [{ ts, price, amount }] and returns the kept prints, oldest first,
/// with how many each pass removed. Pure function.
export function filterOddPrints(prints) {
  const rows = prints.slice().sort((a, b) => a.ts - b.ts);

  // The anchor starts from the *oldest* prints in the window, not the global
  // median: on a multi-month window the global median belongs to whatever era
  // traded most, so the early prints all looked like outliers and a stray
  // 0.1x print at the start slipped through once a re-anchor swept it in.
  const seedN = Math.min(LEVEL_K, rows.length);
  let anchor = median(rows.slice(0, seedN).map((r) => r.price));
  const accepted = [];
  let rejectedRun = [];
  const leveled = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (Math.abs(r.price / anchor - 1) <= LEVEL_TOL) {
      accepted.push(r.price);
      if (accepted.length > LEVEL_K) accepted.shift();
      leveled.push(r);
      rejectedRun = [];
      anchor = median(accepted);
    } else {
      rejectedRun.push(r);
      if (rejectedRun.length >= LEVEL_RERUN) {
        // 150 prints in a row away from the anchor: either the market moved
        // to a new level, or a long burst of bad fills arrived. Decide by
        // looking ahead — after a genuine shift the tape keeps trading at the
        // run's level; after a burst it snaps back to the anchor's.
        const runMed = median(rejectedRun.map((x) => x.price));
        let atNew = 0;
        let atOld = 0;
        for (let j = i + 1; j < Math.min(rows.length, i + 151); j++) {
          const p = rows[j].price;
          if (Math.abs(p / runMed - 1) <= LEVEL_TOL) atNew += 1;
          else if (Math.abs(p / anchor - 1) <= LEVEL_TOL) atOld += 1;
        }
        if (atNew > atOld) {
          // Genuine shift: take the coherent part of the run, but still drop
          // any print far from the run's own level (a bad fill that happened
          // to arrive during the move).
          for (const x of rejectedRun) {
            if (Math.abs(x.price / runMed - 1) > 0.15) continue;
            accepted.push(x.price);
            if (accepted.length > LEVEL_K) accepted.shift();
            leveled.push(x);
          }
          anchor = median(accepted);
        }
        // Otherwise it was a burst: every print in the run stays dropped.
        rejectedRun = [];
      }
    }
  }

  // Pass 2 runs on the level-checked sequence so a bad cluster can never be
  // mistaken for a legit neighbour.
  const kept = [];
  for (let i = 0; i < leveled.length; i++) {
    const price = leveled[i].price;
    const prev = i > 0 ? leveled[i - 1].price : null;
    const next = i < leveled.length - 1 ? leveled[i + 1].price : null;
    const ref = prev != null && next != null ? (prev + next) / 2 : (prev ?? next);
    if (ref != null && ref > 0 && (price < ref * (1 - SPIKE_TOL) || price > ref * (1 + SPIKE_TOL))) {
      continue;
    }
    kept.push(leveled[i]);
  }

  const good = kept.length >= 2 ? kept : rows;
  const usedFallback = good === rows;
  // Counted once at the end so prints accepted by a level shift are never
  // double-counted as dropped. The two filters are reported separately so
  // the UI can explain exactly what each one removed.
  return {
    good: good.sort((a, b) => a.ts - b.ts),
    levelFiltered: usedFallback ? 0 : rows.length - leveled.length,
    spikeFiltered: usedFallback ? 0 : leveled.length - kept.length,
  };
}

/// Bucket a sorted trade sequence into OHLCV candles for `sec`-second bars.
/// OHLC comes straight from the actual fills — open = first trade price,
/// high = highest, low = lowest, close = last, volume = summed base amount —
/// and prices are already USDC-per-XLM (the caller derives them as
/// counter/base for every trade, so direction never flips the quote).
/// Outlier prints are handled by the level/spike filters upstream and by
/// trimExtremeWicks downstream, not by rewriting these numbers.
/// Pure function.
/// Start of the candle bucket that contains `tsMs` for an interval of `sec`
/// seconds. All intervals use plain epoch-aligned buckets so that
/// bar.time % sec === 0 holds — a clean, verifiable invariant for every
/// timeframe. Pure function.
export function bucketStart(tsMs, sec) {
  const s = Math.max(60, Math.floor(Number(sec) || 300));
  return Math.floor(tsMs / 1000 / s) * s;
}

export function aggregateCandles(rows, sec) {
  const buckets = new Map();
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const price = r.price;
    const t = bucketStart(r.ts, sec);
    const b = buckets.get(t);
    if (!b) {
      buckets.set(t, { time: t, open: price, high: price, low: price, close: price, volume: r.amount, n: r.n ?? 1, prices: [price] });
    } else {
      if (price > b.high) b.high = price;
      if (price < b.low) b.low = price;
      b.close = price;
      b.volume += r.amount;
      b.n += r.n ?? 1;
      b.prices.push(price);
    }
  }
  return [...buckets.values()].sort((a, b) => a.time - b.time);
}

/// Cap each candle's wick at ±tolerance of its own median print.
/// `tolerance` widens with the bar size: an isolated 3% print is noise on a
/// 15m bar but a normal week on a 1W bar. Only prints are dropped from the
/// range — bodies and volume are untouched. Pure function.
export function wickTolerance(sec, tolerance) {
  return tolerance ?? (sec >= 604800 ? 0.25 : sec >= 86400 ? 0.15 : sec >= 3600 ? 0.06 : 0.03);
}

export function trimExtremeWicks(candles, sec, tolerance) {
  const tol = wickTolerance(sec, tolerance);
  let trimmed = 0;
  for (const c of candles) {
    c.wickTrimmed = 0;
    if (!c.prices || c.prices.length < 3) continue; // sparse bar: nothing to judge
    const s = c.prices.slice().sort((a, b) => a - b);
    const med = s[s.length >> 1];
    if (!(med > 0)) continue;
    const lo = med * (1 - tol);
    const hi = med * (1 + tol);
    let inHi = -Infinity;
    let inLo = Infinity;
    let outside = 0;
    for (const p of c.prices) {
      if (p >= lo && p <= hi) {
        if (p > inHi) inHi = p;
        if (p < inLo) inLo = p;
      } else outside += 1;
    }
    if (!Number.isFinite(inHi) || outside === 0) continue; // clean bar
    c.high = Math.max(c.open, c.close, inHi);
    c.low = Math.min(c.open, c.close, inLo);
    c.wickTrimmed = outside;
    trimmed += outside;
  }
  return { candles, trimmed };
}

/// Price, volume and trade count over a set of prints. Volume and trades cover
/// every real fill. Prices skip the odd prints the chart skips too: one stray
/// fill at a tenth of the market price would otherwise become the 24h low, or
/// turn a 3% day into -92%. Pure function.
export function summarizeTrades(prints) {
  const { good } = filterOddPrints(prints);
  let volumeBase = 0;
  let volumeQuote = 0;
  for (const r of prints) {
    volumeBase += r.amount;
    volumeQuote += r.amount * r.price;
  }
  let high = null;
  let low = null;
  for (const r of good) {
    if (high == null || r.price > high) high = r.price;
    if (low == null || r.price < low) low = r.price;
  }
  const first = good[0];
  const last = good[good.length - 1];
  return {
    trades: prints.length,
    oddPrintsFiltered: prints.length - good.length,
    volumeBase,
    volumeQuote,
    high,
    low,
    last: last?.price ?? null,
    lastTs: last?.ts ?? null,
    first: first?.price ?? null,
    from: first?.ts ?? null,
    to: last?.ts ?? null,
    changePct: first && last && first.price > 0 ? ((last.price - first.price) / first.price) * 100 : null,
  };
}

/// XLM resting on each side of the book within `pct` percent of `price`. Orders
/// parked far from the market are left out: they are not liquidity anyone would
/// trade against. Null when there is no price to measure from. Pure function.
export function depthNear(book, price, pct) {
  if (!(price > 0)) return null;
  const min = price * (1 - pct / 100);
  const max = price * (1 + pct / 100);
  const within = (levels) => levels.reduce((sum, l) => (l.price >= min && l.price <= max ? sum + l.amount : sum), 0);
  return { pct, price, bids: within(book.bids), asks: within(book.asks) };
}

/// Real 24-hour XLM/USDC DEX statistics from Horizon fills in the trade store.
/// This is market data only — it never uses the LedgerVM proof window.
export async function readMarketStats24h() {
  const cutoff = Date.now() - 24 * 3600 * 1000;
  await refreshNewestTrades();
  await fillBackTo(cutoff);
  keepDrainingTradeStore(cutoff);

  const stats = summarizeTrades(tradeStore.rows.filter((r) => r.ts >= cutoff));
  const windowComplete = reachesBackTo(cutoff);
  return {
    windowHours: 24,
    windowComplete,
    ...stats,
    source: "horizon",
  };
}

/// Quote a strict-send swap: side "buy" = spend USDC for XLM; "sell" = spend XLM for USDC.
export async function quoteSwap(side, amountStr) {
  if (side !== "buy" && side !== "sell") throw new HttpError(400, "side must be 'buy' or 'sell'");
  const units = parseUnits(amountStr);
  const amount = Number(fmtUnits(units));
  const book = await readOrderBook(50);
  let remaining = amount;
  let got = 0;
  if (side === "buy") {
    // Spend USDC and take XLM offers (asks) from the order book.
    for (const level of book.asks) {
      if (remaining <= 1e-9) break;
      const takeXlm = Math.min(level.amount, remaining / level.price);
      got += takeXlm;
      remaining -= takeXlm * level.price;
    }
    if (remaining > Math.max(1e-7, amount * 1e-6)) {
      throw new HttpError(400, "Not enough DEX liquidity to spend that much USDC right now");
    }
  } else {
    // Spend XLM and take USDC bids from the order book.
    for (const level of book.bids) {
      if (remaining <= 1e-9) break;
      const take = Math.min(level.amount, remaining);
      got += take * level.price;
      remaining -= take;
    }
    if (remaining > 1e-7) {
      throw new HttpError(400, "Not enough DEX liquidity to sell that much XLM right now");
    }
  }
  const receiveUnits = BigInt(Math.floor(got * 1e7));
  if (receiveUnits <= 0n) throw new HttpError(400, "Not enough DEX liquidity for this trade");
  return {
    side,
    payAsset: side === "buy" ? "USDC" : "XLM",
    receiveAsset: side === "buy" ? "XLM" : "USDC",
    payAmount: fmtUnits(units),
    receiveAmount: fmtUnits(receiveUnits),
    rate: got / amount,
    bestBid: book.bids[0]?.price ?? null,
    bestAsk: book.asks[0]?.price ?? null,
  };
}

/// Build a classic path payment (strict send) swapping XLM <-> USDC on the Stellar DEX.
export async function buildSwapTx(user, side, amountStr, slippageBps = 50) {
  if (side !== "buy" && side !== "sell") throw new HttpError(400, "side must be 'buy' or 'sell'");
  const payUnits = parseUnits(amountStr, "amount");
  const quote = await quoteSwap(side, amountStr);
  const slip = BigInt(Math.max(0, Math.min(2000, Number(slippageBps) || 0)));
  const recvUnits = parseUnits(quote.receiveAmount, "receive");
  let destMin = (recvUnits * (10_000n - slip)) / 10_000n;
  if (destMin <= 0n) destMin = 1n;

  const w = await readWalletBalances(user);
  if (!w.exists) {
    throw new HttpError(
      400,
      "This account is not on Stellar testnet yet. Use 'Get testnet XLM' to fund it with Friendbot first."
    );
  }
  const payNum = Number(fmtUnits(payUnits));
  if (side === "buy" && Number(w.usdc) < payNum) {
    throw new HttpError(400, `Not enough USDC in your wallet (need ${quote.payAmount} USDC). Sell XLM or borrow USDC first.`);
  }
  if (side === "sell" && Number(w.xlmSpendable) < payNum) {
    throw new HttpError(400, notEnoughXlm(w));
  }

  const ops = [];
  let addedTrustline = false;
  if (quote.receiveAsset === "USDC" && !w.usdcTrustline) {
    ops.push(Operation.changeTrust({ asset: USDC_ASSET }));
    addedTrustline = true;
  }
  ops.push(
    Operation.pathPaymentStrictSend({
      sendAsset: side === "buy" ? USDC_ASSET : XLM_ASSET,
      sendAmount: quote.payAmount,
      destination: user,
      destAsset: side === "buy" ? XLM_ASSET : USDC_ASSET,
      destMin: fmtUnits(destMin),
      path: [],
    })
  );
  const tx = await buildClassicTx(user, ops);
  return { tx, quote, minReceive: fmtUnits(destMin), addedTrustline };
}

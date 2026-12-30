#!/usr/bin/env node
// LedgerLend leverage maths tests.
//
//   node scripts/test-leverage.mjs
//
// Pure unit tests of frontend/src/leverage.js — the module that works out what
// a collateralized long asks for and what the account would then look like.
// No network, no signing, no transactions: fixtures only.
import assert from "node:assert/strict";
import {
  planLeverage,
  leverageSteps,
  clampLeverage,
  riskBand,
  MIN_LEVERAGE,
  MAX_LEVERAGE,
  XLM_LTV,
  XLM_LIQ_THRESHOLD,
  USDC_LIQ_THRESHOLD,
} from "../frontend/src/leverage.js";

let passed = 0;
let failed = 0;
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

const PRICE = 1.5659;

// A funded account: 210 XLM supplied as collateral, $30 USDC debt, XLM
// collateral already enabled — mirrors the demo account's on-chain state.
const account = {
  wallet: { XLM: "9684.9863083", USDC: "191.9266495" },
  supplied: { XLM: "210", USDC: "0" },
  collateral: { XLM: true, USDC: false },
  weightedCollateralUsd: 210 * PRICE * XLM_LIQ_THRESHOLD, // 246.03…
  collateralValueUsd: 210 * PRICE,
  debtUsd: 30,
  borrowPowerUsd: 210 * PRICE * XLM_LTV - 30,
  healthFactor: (210 * PRICE * XLM_LIQ_THRESHOLD) / 30,
  liquidationXlmPrice: 30 / (210 * XLM_LIQ_THRESHOLD),
};

const markets = {
  reserves: [
    { symbol: "XLM", ltvPct: 65, liqThresholdPct: 75 },
    { symbol: "USDC", availableUsd: 170, ltvPct: 80, liqThresholdPct: 85 },
  ],
};

const plan = (over = {}) =>
  planLeverage({ collateralXlm: 100, leverage: 1.5, xlmPrice: PRICE, account, markets, ...over });

/* ═══ 1 — constants ═════════════════════════════════════════════════ */

console.log("\n[1] pool constants and bounds");

test("XLM LTV is the pool's 65%", () => assert.equal(XLM_LTV, 0.65));
test("XLM liquidation threshold is the pool's 75%", () => assert.equal(XLM_LIQ_THRESHOLD, 0.75));
test("USDC liquidation threshold is the pool's 85%", () => assert.equal(USDC_LIQ_THRESHOLD, 0.85));
test("max leverage is 1 + LTV = 1.65", () => assert.equal(MAX_LEVERAGE, 1.65));
test("min leverage is 1 (no borrow)", () => assert.equal(MIN_LEVERAGE, 1));
test("slider bounds are sane", () => {
  assert.ok(MIN_LEVERAGE < MAX_LEVERAGE);
  assert.ok(MAX_LEVERAGE <= 1 / (1 - XLM_LIQ_THRESHOLD), "must stay under the liquidation ceiling of 4.0");
});

/* ═══ 2 — leverage = exposure / collateral ══════════════════════════ */

console.log("\n[2] leverage is exposure ÷ collateral");

test("borrow = collateral × (L − 1)", () => {
  const p = plan({ leverage: 1.5 });
  assert.ok(Math.abs(p.borrowUsd - 100 * PRICE * 0.5) < 1e-9, `got ${p.borrowUsd}`);
});

test("1.50x gives exposure exactly 1.50× collateral", () => {
  const p = plan({ leverage: 1.5 });
  assert.ok(Math.abs(p.exposureUsd / p.collateralUsd - 1.5) < 1e-9);
  assert.ok(Math.abs(p.effective - 1.5) < 1e-9);
});

test("1.65x is exactly the 65% LTV — never above it", () => {
  const p = plan({ leverage: MAX_LEVERAGE });
  const ltvUsed = p.borrowUsd / p.collateralUsd;
  assert.ok(Math.abs(ltvUsed - 0.65) < 1e-9, `LTV used ${ltvUsed}`);
  assert.ok(ltvUsed <= XLM_LTV + 1e-12, "must not exceed the pool's XLM LTV");
  assert.ok(Math.abs(p.effective - 1.65) < 1e-9);
});

test("leverage 1 borrows nothing", () => {
  const p = plan({ leverage: 1 });
  assert.equal(p.borrowUsd, 0);
  assert.equal(p.borrowUsdc, 0);
  assert.equal(p.effective, 1);
});

test("every leverage in range stays within LTV", () => {
  for (let l = 1; l <= MAX_LEVERAGE + 0.001; l += 0.05) {
    const p = plan({ leverage: l });
    const ltv = p.collateralUsd > 0 ? p.borrowUsd / p.collateralUsd : 0;
    assert.ok(ltv <= XLM_LTV + 1e-9, `LTV ${ltv} at leverage ${l}`);
    assert.ok(Math.abs(p.effective - l) < 1e-9, `effective ${p.effective} != requested ${l}`);
  }
});

/* ═══ 3 — clamping and risk bands ═══════════════════════════════════ */

console.log("\n[3] clamping and risk bands");

test("leverage above the cap is clamped to 1.65", () => assert.equal(clampLeverage(99), 1.65));
test("leverage below 1 is clamped to 1", () => assert.equal(clampLeverage(0.2), 1));
test("non-numeric leverage falls back to 1", () => assert.equal(clampLeverage("abc"), 1));
test("NaN leverage falls back to 1", () => assert.equal(clampLeverage(NaN), 1));
test("plan never reports leverage beyond the cap", () => {
  assert.equal(plan({ leverage: 50 }).leverage, 1.65);
});
test("risk bands split at 1.25 and 1.50", () => {
  assert.equal(riskBand(1).key, "low");
  assert.equal(riskBand(1.25).key, "low");
  assert.equal(riskBand(1.3).key, "mid");
  assert.equal(riskBand(1.5).key, "mid");
  assert.equal(riskBand(1.55).key, "high");
  assert.equal(riskBand(1.65).key, "high");
});

/* ═══ 4 — projected health factor and liquidation ═══════════════════ */

console.log("\n[4] health factor and liquidation price");

test("health factor = weightedCollateral ÷ debt, matching the contract", () => {
  const p = plan({ leverage: 1.65 });
  const weighted = account.weightedCollateralUsd + 100 * PRICE * XLM_LIQ_THRESHOLD;
  const debt = account.debtUsd + p.borrowUsd;
  assert.ok(Math.abs(p.projectedWeightedUsd - weighted) < 1e-9);
  assert.ok(Math.abs(p.projectedDebtUsd - debt) < 1e-9);
  assert.ok(Math.abs(p.healthFactor - weighted / debt) < 1e-9);
});

test("health factor falls as leverage rises", () => {
  const low = plan({ leverage: 1.1 });
  const high = plan({ leverage: 1.65 });
  assert.ok(high.healthFactor < low.healthFactor, `${high.healthFactor} !< ${low.healthFactor}`);
  assert.ok(high.healthFactor < account.healthFactor, "must be worse than doing nothing");
});

test("liquidation price = (debt − USDC-weighted) ÷ (XLM supplied × 75%)", () => {
  const p = plan({ leverage: 1.65 });
  const debt = account.debtUsd + p.borrowUsd;
  const xlmSupplied = Number(account.supplied.XLM) + 100;
  const expected = debt / (xlmSupplied * XLM_LIQ_THRESHOLD);
  assert.ok(Math.abs(p.liquidationXlmPrice - expected) < 1e-9, `${p.liquidationXlmPrice} != ${expected}`);
});

test("liquidation price is below the current price, and the drop is reported", () => {
  const p = plan({ leverage: 1.65 });
  assert.ok(p.liquidationXlmPrice > 0);
  assert.ok(p.liquidationXlmPrice < PRICE, "must be below oracle to be a real risk");
  assert.ok(p.liqDropPct > 0 && p.liqDropPct < 100);
});

test("zero collateral adds no debt — the existing liquidation price is unchanged", () => {
  const p = plan({ collateralXlm: 0, leverage: 1.65 });
  assert.equal(p.borrowUsd, 0);
  assert.equal(p.healthFactor, account.healthFactor, "unchanged with no new position");
  assert.ok(p.liquidationXlmPrice != null, "existing debt still has a liquidation price");
  assert.ok(Math.abs(p.liquidationXlmPrice - account.liquidationXlmPrice) < 1e-9);
});

test("no debt at all → health factor is null, not a fake number", () => {
  const p = plan({
    collateralXlm: 100,
    leverage: 1,
    account: { ...account, debtUsd: 0, weightedCollateralUsd: 0 },
  });
  assert.equal(p.borrowUsd, 0);
  assert.equal(p.healthFactor, null);
  assert.equal(p.liquidationXlmPrice, null);
});

/* ═══ 5 — validation ════════════════════════════════════════════════ */

console.log("\n[5] validation");

test("zero collateral is rejected with a reason", () => {
  const p = plan({ collateralXlm: 0 });
  assert.equal(p.ok, false);
  assert.ok(p.reasons.some((r) => /post as collateral/.test(r)), p.reasons.join(" | "));
});

test("missing price is rejected", () => {
  const p = plan({ xlmPrice: 0 });
  assert.equal(p.ok, false);
  assert.ok(p.reasons.some((r) => /price/i.test(r)));
});

test("collateral above the wallet balance is rejected", () => {
  const p = plan({ collateralXlm: 999999 });
  assert.equal(p.ok, false);
  assert.ok(p.reasons.some((r) => /Not enough XLM/.test(r)), p.reasons.join(" | "));
});

// The borrow is collateral × (L − 1) and L is capped at 1 + LTV, so the amount
// borrowed can never exceed the LTV the pool grants on the collateral being
// posted — plus whatever borrow power already existed. Assert the invariant
// rather than a rejection that is unreachable by construction.
test("borrow never exceeds the available borrow power", () => {
  for (const l of [1, 1.2, 1.5, 1.65]) {
    for (const c of [1, 10, 100, 5000]) {
      const p = plan({ collateralXlm: c, leverage: l });
      assert.ok(
        p.borrowUsd <= p.availableUsd + 1e-9,
        `borrow ${p.borrowUsd} > available ${p.availableUsd} at ${l}x on ${c} XLM`,
      );
    }
  }
});

test("existing debt reduces headroom but never goes negative", () => {
  const p = plan({ collateralXlm: 1, leverage: 1.65 });
  assert.ok(p.availableUsd >= 0, `available ${p.availableUsd}`);
  assert.ok(p.availableUsd >= p.borrowUsd - 1e-9);
});

test("borrow beyond the pool's available USDC is rejected", () => {
  const p = plan({ collateralXlm: 100, leverage: 1.65, markets: { reserves: [{ symbol: "USDC", availableUsd: 1 }] } });
  assert.equal(p.ok, false);
  assert.ok(p.reasons.some((r) => /available to borrow/.test(r)), p.reasons.join(" | "));
});

test("a reasonable position passes", () => {
  const p = plan({ collateralXlm: 100, leverage: 1.5 });
  assert.equal(p.ok, true, p.reasons.join(" | "));
  assert.equal(p.reasons.length, 0);
});

/* ═══ 6 — step planning ═════════════════════════════════════════════ */

console.log("\n[6] on-chain step ordering");

test("steps are supply → enable collateral → borrow → swap", () => {
  const p = plan({ account: { ...account, collateral: { XLM: false, USDC: false } } });
  const steps = leverageSteps(p, { slippageBps: 50 });
  assert.deepEqual(
    steps.map((s) => s.action),
    ["supply", "collateral", "borrow", "trade"],
  );
  assert.equal(steps[3].side, "buy", "borrowed USDC buys XLM");
});

// The collateral field means "post this much more", so supply is always part
// of the chain when collateral > 0 — even if the account already has XLM
// supplied. Only the enable step is conditional on the flag being off.
test("XLM already enabled as collateral skips only the enable step", () => {
  const steps = leverageSteps(plan(), { slippageBps: 50 });
  assert.deepEqual(
    steps.map((s) => s.action),
    ["supply", "borrow", "trade"],
  );
});

test("no collateral and no borrow → no steps", () => {
  const steps = leverageSteps(plan({ collateralXlm: 0, leverage: 1 }), { slippageBps: 50 });
  assert.equal(steps.length, 0);
});

test("every step carries the amount the plan promised", () => {
  const p = plan({ leverage: 1.65 });
  const steps = leverageSteps(p, { slippageBps: 50 });
  const supply = steps.find((s) => s.action === "supply");
  const borrow = steps.find((s) => s.action === "borrow");
  const trade = steps.find((s) => s.action === "trade");
  assert.equal(Number(supply.amount), 100);
  assert.ok(Math.abs(Number(borrow.amount) - p.borrowUsdc) < 1e-6);
  assert.ok(Math.abs(Number(trade.amount) - p.borrowUsdc) < 1e-6, "swap spends exactly what was borrowed");
});

test("slippage is passed through to the swap step", () => {
  const steps = leverageSteps(plan(), { slippageBps: 100 });
  assert.equal(steps.find((s) => s.action === "trade").slippageBps, 100);
});

/* ═══ 7 — no invented numbers ═══════════════════════════════════════ */

console.log("\n[7] nothing is invented");

test("a zero price produces zeros, not guesses", () => {
  const p = plan({ xlmPrice: 0 });
  assert.equal(p.collateralUsd, 0);
  assert.equal(p.borrowUsd, 0);
  assert.equal(p.exposureUsd, 0);
});

test("no account (wallet not connected) still plans safely", () => {
  const p = planLeverage({ collateralXlm: 10, leverage: 1.5, xlmPrice: PRICE, account: null, markets });
  assert.equal(p.ok, false, "cannot open a position with no account state");
  assert.equal(p.currentHealthFactor, null);
});

test("leverage never exceeds the cap whatever is passed in", () => {
  for (const v of [-5, 0, 1, 1.65, 1.66, 10, "2", null, undefined, NaN]) {
    assert.ok(clampLeverage(v) >= 1 && clampLeverage(v) <= 1.65, `clamp(${v}) = ${clampLeverage(v)}`);
  }
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);

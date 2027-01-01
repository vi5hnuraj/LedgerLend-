// Leverage maths for LedgerLend's collateralized long.
//
// A leverage position posts XLM as collateral, borrows USDC against it at the
// pool's XLM LTV, and buys more XLM on the Stellar DEX. Nothing here is a
// client-side estimate of anything that matters: the borrow, the swap and the
// resulting health factor are all settled by the LendingPool contract and the
// DEX. This module only works out *what to ask for* and *what the account
// would then look like*, so the ticket can show the numbers before you sign.

// Pool parameters, in the same units the contract uses (basis points / 100).
import { spendable } from "./limits.js";

export const XLM_LTV = 0.65; // ltvBps 6500
export const XLM_LIQ_THRESHOLD = 0.75; // liqThresholdBps 7500
export const USDC_LIQ_THRESHOLD = 0.85; // liqThresholdBps 8500

// One pass: exposure = collateral + borrowed, and borrowed <= LTV x collateral,
// so leverage = 1 + borrow/collateral <= 1 + LTV = 1.65.
// Pushing past that would need re-collateralising the borrowed XLM, which
// this flow deliberately does not do — one borrow, one swap, nothing looped.
export const MIN_LEVERAGE = 1;
export const MAX_LEVERAGE = 1 + XLM_LTV; // 1.65

export const clampLeverage = (v) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return MIN_LEVERAGE;
  return Math.min(MAX_LEVERAGE, Math.max(MIN_LEVERAGE, n));
};

export const riskBand = (lev) => {
  const l = clampLeverage(lev);
  if (l <= 1.25) return { key: "low", label: "Low risk" };
  if (l <= 1.5) return { key: "mid", label: "Medium risk" };
  return { key: "high", label: "High risk" };
};

/**
 * Work out a leverage position and its effect on the account.
 *
 * @param {object}  p
 * @param {number}  p.collateralXlm  XLM posted as collateral for this position
 * @param {number}  p.leverage       target leverage for this position (1 … 1.65)
 * @param {number}  p.xlmPrice       LedgerVM XLM price in USD
 * @param {object}  p.account        current on-chain account view (may be null)
 * @param {object}  p.markets        market view, for USDC liquidity (may be null)
 * @returns {object} plan — every field derived from the inputs above
 */
export function planLeverage({ collateralXlm, leverage, xlmPrice, account, markets }) {
  const coll = Math.max(0, Number(collateralXlm) || 0);
  const px = Math.max(0, Number(xlmPrice) || 0);
  const lev = clampLeverage(leverage);

  const collUsd = coll * px;
  // L = (collateral + borrowed) / collateral  =>  borrowed = collateral x (L - 1)
  const borrowUsd = collUsd * (lev - 1);
  const borrowUsdc = borrowUsd; // 1 USDC is worth $1 by definition
  const exposureUsd = collUsd + borrowUsd;
  const effective = collUsd > 0 ? exposureUsd / collUsd : MIN_LEVERAGE;

  const walletXlm = spendable(account, "XLM");
  const walletUsdc = Math.max(0, Number(account?.wallet?.USDC) || 0);

  // Remaining capacity after posting this collateral: existing room plus the
  // 65% LTV the pool grants on the XLM we are about to supply.
  const existingPower = Math.max(0, Number(account?.borrowPowerUsd) || 0);
  const availableUsd = existingPower + collUsd * XLM_LTV;

  const usdcReserve = (markets?.reserves || []).find((r) => r.symbol === "USDC");
  const poolUsdcAvailableUsd = Math.max(0, Number(usdcReserve?.availableUsd) || 0);

  // ── projected account state: existing + this position ────────────────
  // The contract's health factor is weightedCollateral / debt, where each
  // collateral asset is weighted by its liquidation threshold (XLM 75%,
  // USDC 85%). Mirror that here so the preview matches what the chain says.
  const exWeightedUsd = Math.max(0, Number(account?.weightedCollateralUsd) || 0);
  const exDebtUsd = Math.max(0, Number(account?.debtUsd) || 0);
  const exXlmSupplied = Math.max(0, Number(account?.supplied?.XLM) || 0);
  const exUsdcSupplied = Math.max(0, Number(account?.supplied?.USDC) || 0);
  const exUsdcWeighted = account?.collateral?.USDC ? exUsdcSupplied * USDC_LIQ_THRESHOLD : 0;

  const newDebtUsd = exDebtUsd + borrowUsd;
  const newWeightedUsd = exWeightedUsd + collUsd * XLM_LIQ_THRESHOLD;
  const newXlmSupplied = exXlmSupplied + coll;

  const healthFactor = newDebtUsd > 0 ? newWeightedUsd / newDebtUsd : null;
  const liquidatable = healthFactor !== null && healthFactor < 1;

  // XLM price at which health factor reaches 1.00 — same algebra as
  // backend/src/lending.js liquidationXlmPrice.
  let liquidationXlmPrice = null;
  if (newDebtUsd > 0 && newXlmSupplied > 0) {
    const need = newDebtUsd - exUsdcWeighted;
    if (need > 0) liquidationXlmPrice = need / (newXlmSupplied * XLM_LIQ_THRESHOLD);
  }
  const liqDropPct =
    liquidationXlmPrice != null && px > 0 ? ((px - liquidationXlmPrice) / px) * 100 : null;

  const reasons = [];
  if (!(coll > 0)) reasons.push("Enter the XLM you want to post as collateral.");
  if (!(px > 0)) reasons.push("XLM price is not available yet.");
  if (coll > walletXlm) reasons.push(`Not enough XLM in your wallet (you have ${walletXlm.toFixed(4)} XLM).`);
  if (borrowUsd > availableUsd + 1e-9)
    reasons.push(`Borrow of $${borrowUsd.toFixed(2)} exceeds your borrow power ($${availableUsd.toFixed(2)} after posting collateral).`);
  if (borrowUsd > poolUsdcAvailableUsd + 1e-9)
    reasons.push(`The pool only has $${poolUsdcAvailableUsd.toFixed(2)} of USDC available to borrow.`);

  return {
    leverage: lev,
    collateralXlm: coll,
    collateralUsd: collUsd,
    borrowUsd,
    borrowUsdc,
    exposureUsd,
    effective,
    risk: riskBand(lev),
    availableUsd,
    poolUsdcAvailableUsd,
    walletXlm,
    walletUsdc,
    // what this position adds to the account
    addsCollateral: coll > 0,
    needsCollateralEnabled: !account?.collateral?.XLM,
    // projected totals (existing + this position)
    projectedDebtUsd: newDebtUsd,
    projectedWeightedUsd: newWeightedUsd,
    projectedXlmSupplied: newXlmSupplied,
    healthFactor,
    liquidatable,
    liquidationXlmPrice,
    liqDropPct,
    currentHealthFactor: account?.healthFactor ?? null,
    currentLiquidationXlmPrice: account?.liquidationXlmPrice ?? null,
    ok: reasons.filter(Boolean).length === 0,
    reasons: reasons.filter(Boolean),
  };
}

/**
 * The ordered on-chain steps needed to open a position. Each becomes one
 * wallet signature — nothing is bundled, so a failure mid-way leaves the
 * account in a recoverable state (collateral posted, no debt, or debt with
 * no new XLM, both closable from Lend).
 */
export function leverageSteps(plan, { slippageBps }) {
  const steps = [];
  if (plan.addsCollateral)
    steps.push({
      action: "supply",
      asset: "XLM",
      amount: String(plan.collateralXlm),
      label: `Post ${plan.collateralXlm.toFixed(4)} XLM collateral`,
    });
  if (plan.needsCollateralEnabled && plan.addsCollateral)
    steps.push({ action: "collateral", asset: "XLM", enabled: true, label: "Enable XLM as collateral" });
  if (plan.borrowUsd > 0)
    steps.push({
      action: "borrow",
      amount: plan.borrowUsdc.toFixed(7),
      label: `Borrow ${plan.borrowUsdc.toFixed(4)} USDC`,
    });
  if (plan.borrowUsd > 0)
    steps.push({
      action: "trade",
      side: "buy",
      amount: plan.borrowUsdc.toFixed(7),
      slippageBps,
      label: `Buy XLM with the borrowed USDC on the DEX`,
    });
  return steps;
}

// On-chain LedgerLend lending views + transaction preparation.
// Every number comes from Stellar testnet: pool reserves/account state from the
// deployed Soroban contract, wallet balances from Horizon and the XLM price
// from LedgerVM.
import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { HttpError } from "./errors.js";
import {
  DEMO_ACCOUNT,
  DEMO_KEYPAIR,
  ONE,
  PRICE_SCALE,
  NETWORK,
  fmtUnits,
  parseUnits,
  toNum,
  readWalletBalances,
  buildContractCallTx,
  buildClassicTx,
  buildSwapTx,
  submitTx,
  USDC_ASSET,
  XLM_ASSET,
} from "./stellar.js";
import { Operation, Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";

export { DEMO_ACCOUNT };

const scAddr = (a) => new Address(a).toScVal();
const scI128 = (v) => nativeToScVal(BigInt(v), { type: "i128" });
const scAsset = (asset) => xdr.ScVal.scvU32(asset === "XLM" ? 0 : 1);
const scBool = (b) => xdr.ScVal.scvBool(Boolean(b));
const isAddress = (v) => typeof v === "string" && /^G[A-Z2-7]{55}$/.test(v);

// ── Transaction log (real Stellar tx hashes submitted through LedgerLend) ────────
const logFile = path.join(config.dataDir, "txlog.json");
function readLog() {
  try {
    const rows = JSON.parse(fs.readFileSync(logFile, "utf8"));
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}
export function appendLog(entry) {
  const rows = readLog();
  const row = {
    id: `tx_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    ts: Date.now(),
    user: entry.user,
    mode: entry.mode || null,
    type: entry.type || "contract",
    asset: entry.asset || null,
    amount: entry.amount ?? null,
    detail: entry.detail || "Stellar testnet transaction",
    hash: entry.hash || null,
    status: entry.status || "SUCCESS",
  };
  rows.unshift(row);
  if (rows.length > 1000) rows.length = 1000;
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  fs.writeFileSync(logFile, JSON.stringify(rows, null, 2));
  return row;
}
export function history(user, limit = 100) {
  const rows = readLog();
  return (user ? rows.filter((r) => r.user === user) : rows).slice(0, limit);
}

// ── Views ───────────────────────────────────────────────────────────────────

export function priceView(price) {
  const PRICE_DEC = 14;
  const twapStr = fmtUnits(price.twap, PRICE_DEC);
  const vwapStr = fmtUnits(price.vwap, PRICE_DEC);
  const priceNum = Number(twapStr);
  return {
    pair: "XLM/USDC",
    base: "XLM",
    quote: "USDC",
    price: priceNum,
    priceStr: twapStr,
    twap: twapStr,
    vwap: vwapStr,
    twapRaw: String(price.twap),
    vwapRaw: String(price.vwap),
    decimals: PRICE_DEC,
    startMs: Number(price.startMs),
    endMs: Number(price.endMs),
    startLedger: price.startLedger,
    endLedger: price.endLedger,
    tradeCount: price.tradeCount,
    baseVolume: fmtUnits(BigInt(price.baseVolume), 7),
    quoteVolume: fmtUnits(BigInt(price.quoteVolume), 7),
    journalDigest: price.journalDigest,
    acceptedAt: price.acceptedAt,
    checkpointId: price.checkpointId,
    source: price.source || "ledgervm",
    fetchedAt: price.fetchedAt || Date.now(),
    oracle: config.oracleAddress,
    pool: config.poolAddress,
    verifier: config.verifierAddress,
  };
}

/// Market view from real on-chain pool reserves + LedgerVM price.
export function marketView(price, reserves) {
  const pv = priceView(price);
  const xlmPx = pv.price;
  const rXlm = reserves.find((r) => r.symbol === "XLM") || {
    symbol: "XLM", totalSupplied: "0", totalBorrowed: "0", ltvBps: 6500, liqThresholdBps: 7500, liqBonusBps: 500, collateralOnly: true,
  };
  const rUsdc = reserves.find((r) => r.symbol === "USDC") || {
    symbol: "USDC", totalSupplied: "0", totalBorrowed: "0", supplyAprBps: 0, borrowAprBps: 200, ltvBps: 8000, liqThresholdBps: 8500, liqBonusBps: 500, collateralOnly: false,
  };
  const xlmSupplied = BigInt(rXlm.totalSupplied);
  const usdcSupplied = BigInt(rUsdc.totalSupplied);
  const usdcBorrowed = BigInt(rUsdc.totalBorrowed);
  const usdcAvailable = usdcSupplied > usdcBorrowed ? usdcSupplied - usdcBorrowed : 0n;
  const xlmSuppliedUsd = toNum(xlmSupplied) * xlmPx;
  const usdcSuppliedUsd = toNum(usdcSupplied);
  const borrowUsd = toNum(usdcBorrowed);
  const utilisationPct = usdcSupplied > 0n ? (Number(usdcBorrowed) / Number(usdcSupplied)) * 100 : 0;

  const xlmReserve = {
    symbol: "XLM",
    name: "Stellar (testnet XLM)",
    priceUsd: xlmPx,
    totalSupplied: fmtUnits(xlmSupplied),
    totalSuppliedUsd: xlmSuppliedUsd,
    totalBorrowed: "0",
    totalBorrowedUsd: 0,
    availableUsd: 0,
    supplyApy: 0,
    borrowApy: 0,
    ltvPct: rXlm.ltvBps / 100,
    liqThresholdPct: rXlm.liqThresholdBps / 100,
    liqBonusPct: rXlm.liqBonusBps / 100,
    collateralOnly: true,
    token: rXlm.token || config.xlmSac,
  };
  const usdcReserve = {
    symbol: "USDC",
    name: "USD Coin (Circle testnet)",
    priceUsd: 1,
    totalSupplied: fmtUnits(usdcSupplied),
    totalSuppliedUsd: usdcSuppliedUsd,
    totalBorrowed: fmtUnits(usdcBorrowed),
    totalBorrowedUsd: borrowUsd,
    available: fmtUnits(usdcAvailable),
    availableUsd: toNum(usdcAvailable),
    supplyApy: rUsdc.supplyAprBps / 100,
    borrowApy: rUsdc.borrowAprBps / 100,
    ltvPct: rUsdc.ltvBps / 100,
    liqThresholdPct: rUsdc.liqThresholdBps / 100,
    liqBonusPct: rUsdc.liqBonusBps / 100,
    collateralOnly: false,
    token: rUsdc.token || config.usdcSac,
  };

  return {
    price: pv,
    reserves: [xlmReserve, usdcReserve],
    totals: {
      totalMarketUsd: xlmSuppliedUsd + usdcSuppliedUsd,
      availableUsd: toNum(usdcAvailable),
      borrowedUsd: borrowUsd,
      utilisationPct,
      xlmPriceUsd: xlmPx,
    },
    source: "on-chain",
    ts: Date.now(),
  };
}

/// Account view from the real on-chain pool `account(user)` + wallet balances.
export function accountView(price, poolAcct, wallet) {
  const pv = priceView(price);
  const xlmPrice = pv.price;
  const xlmSupplied = BigInt(poolAcct.xlmSupplied);
  const usdcSupplied = BigInt(poolAcct.usdcSupplied);
  const debt = BigInt(poolAcct.debt);
  const borrowPower = BigInt(poolAcct.borrowPower);
  const collateralValue = BigInt(poolAcct.collateralValue);
  const weighted = BigInt(poolAcct.weightedCollateral);
  const healthRaw = BigInt(poolAcct.health);

  const healthFactor = debt === 0n ? null : Number(healthRaw) / 1e18;
  const liquidatable = healthFactor !== null && healthFactor < 1;

  // XLM price (USDC per XLM) at which health factor reaches 1.00.
  let liquidationXlmPrice = null;
  if (debt > 0n && poolAcct.xlmCollateral && xlmSupplied > 0n) {
    const usdcWeighted = poolAcct.usdcCollateral ? (usdcSupplied * 8500n) / 10000n : 0n;
    if (debt > usdcWeighted) {
      const need = debt - usdcWeighted;
      const liq14 = (need * PRICE_SCALE * 10000n) / (xlmSupplied * 7500n);
      liquidationXlmPrice = Number(liq14) / 1e14;
    }
  }

  const walletXlm = Number(wallet?.xlm ?? 0);
  const walletUsdc = Number(wallet?.usdc ?? 0);
  const suppliedXlmUsd = toNum(xlmSupplied) * xlmPrice;
  const suppliedUsdcUsd = toNum(usdcSupplied);
  const debtUsd = toNum(debt);

  return {
    address: null,
    isDemo: false,
    wallet: {
      XLM: wallet?.xlm ?? "0",
      USDC: wallet?.usdc ?? "0",
      XLM_usd: walletXlm * xlmPrice,
      USDC_usd: walletUsdc,
    },
    supplied: {
      XLM: fmtUnits(xlmSupplied),
      USDC: fmtUnits(usdcSupplied),
      XLM_usd: suppliedXlmUsd,
      USDC_usd: suppliedUsdcUsd,
    },
    collateral: { XLM: Boolean(poolAcct.xlmCollateral), USDC: Boolean(poolAcct.usdcCollateral) },
    collateralValueUsd: toNum(collateralValue),
    weightedCollateralUsd: toNum(weighted),
    debtUsd,
    debt: fmtUnits(debt),
    borrowPowerUsd: toNum(borrowPower),
    borrowPower: fmtUnits(borrowPower),
    healthFactor,
    liquidatable,
    liquidationXlmPrice,
    // Net worth = wallet + supplied − borrowed (XLM at the LedgerVM proof-verified price, USDC at its protected $1 peg).
    netWorthUsd: walletXlm * xlmPrice + walletUsdc + suppliedXlmUsd + suppliedUsdcUsd - debtUsd,
    usdcTrustline: Boolean(wallet?.usdcTrustline),
    accountExists: Boolean(wallet?.exists),
  };
}

/// `rawPrice` must be the raw LedgerVM price (BigInt fields), not the
/// already-rendered `view.price` — `accountView` re-renders it internally.
export function attachAccount(view, user, poolAcct, wallet, rawPrice) {
  if (!rawPrice) throw new Error("attachAccount requires the raw LedgerVM price");
  const acct = accountView(rawPrice, poolAcct, wallet);
  acct.address = user;
  acct.isDemo = user === DEMO_ACCOUNT;
  return { ...view, account: acct, walletOnChain: wallet };
}

// ── Prepare real on-chain actions ───────────────────────────────────────────

function requireAsset(asset) {
  if (asset !== "XLM" && asset !== "USDC") throw new HttpError(400, "asset must be XLM or USDC");
  return asset;
}

export async function prepareAction(body) {
  const { user, mode, action } = body || {};
  if (!isAddress(user)) throw new HttpError(400, "user must be a valid Stellar address (G...)");
  // Any wallet mode (the kit's modules are many: Varial, MetaMask, xBull…)
  // means the browser signs; "demo" means the backend signs with the demo key.
  if (mode !== "demo" && !["freighter", "wallet", "kit"].includes(mode)) {
    throw new HttpError(400, "mode must be 'demo' or a connected-wallet mode");
  }
  if (mode === "demo" && user !== DEMO_ACCOUNT) {
    throw new HttpError(400, "Demo mode only signs for the demo testnet account. Connect a wallet for your own account.");
  }

  let tx;
  let log;

  if (action === "supply" || action === "withdraw") {
    const asset = requireAsset(body.asset);
    const units = parseUnits(body.amount);
    const amountStr = fmtUnits(units);
    if (action === "supply") {
      const w = await readWalletBalances(user);
      if (!w.exists) {
        throw new HttpError(400, "This account is not on Stellar testnet yet. Use 'Get testnet XLM' to fund it with Friendbot first.");
      }
      if (asset === "USDC" && !w.usdcTrustline) {
        throw new HttpError(400, "USDC trustline is missing. Enable USDC first, then supply USDC.");
      }
      const have = Number(asset === "XLM" ? w.xlm : w.usdc);
      if (have < Number(amountStr)) {
        throw new HttpError(400, `Not enough ${asset} in your wallet (you have ${have.toFixed(4)} ${asset}).`);
      }
    }
    tx = await buildContractCallTx(user, action, [scAddr(user), scAsset(asset), scI128(units)]);
    log = {
      type: action,
      asset,
      amount: amountStr,
      detail: action === "supply" ? `Supplied ${amountStr} ${asset} to the pool` : `Withdrew ${amountStr} ${asset} from the pool`,
    };
  } else if (action === "collateral") {
    const asset = requireAsset(body.asset);
    const enabled = Boolean(body.enabled);
    tx = await buildContractCallTx(user, "set_collateral", [scAddr(user), scAsset(asset), scBool(enabled)]);
    log = {
      type: "collateral",
      asset,
      amount: null,
      detail: `${enabled ? "Enabled" : "Disabled"} ${asset} as collateral`,
    };
  } else if (action === "borrow") {
    const units = parseUnits(body.amount);
    const amountStr = fmtUnits(units);
    const w = await readWalletBalances(user);
    if (!w.exists) {
      throw new HttpError(400, "This account is not on Stellar testnet yet. Use 'Get testnet XLM' to fund it with Friendbot first.");
    }
    if (!w.usdcTrustline) {
      throw new HttpError(400, "Enable a USDC trustline first so the pool can send you borrowed USDC.");
    }
    tx = await buildContractCallTx(user, "borrow", [scAddr(user), scI128(units)]);
    log = { type: "borrow", asset: "USDC", amount: amountStr, detail: `Borrowed ${amountStr} USDC against collateral` };
  } else if (action === "repay") {
    const units = parseUnits(body.amount);
    const amountStr = fmtUnits(units);
    tx = await buildContractCallTx(user, "repay", [scAddr(user), scI128(units)]);
    log = { type: "repay", asset: "USDC", amount: amountStr, detail: `Repaid ${amountStr} USDC` };
  } else if (action === "liquidate") {
    const target = body.target;
    if (!isAddress(target)) throw new HttpError(400, "target must be a valid Stellar address");
    const units = parseUnits(body.amount);
    const amountStr = fmtUnits(units);
    tx = await buildContractCallTx(user, "liquidate", [scAddr(user), scAddr(target), scI128(units)]);
    log = { type: "liquidate", asset: "USDC", amount: amountStr, detail: `Liquidated ${target.slice(0, 6)}…${target.slice(-4)} (repaid ${amountStr} USDC)` };
  } else if (action === "trustline") {
    const w = await readWalletBalances(user);
    if (w.usdcTrustline) throw new HttpError(400, "Your wallet already has USDC enabled.");
    tx = await buildClassicTx(user, [Operation.changeTrust({ asset: USDC_ASSET })]);
    log = { type: "trustline", asset: "USDC", amount: null, detail: "Enabled USDC (Circle testnet) in wallet" };
  } else if (action === "trade") {
    const built = await buildSwapTx(user, body.side, body.amount, body.slippageBps ?? 50);
    tx = built.tx;
    const q = built.quote;
    log = {
      type: "trade",
      asset: q.payAsset,
      amount: q.payAmount,
      detail: `Swapped ${q.payAmount} ${q.payAsset} → ${q.receiveAmount} ${q.receiveAsset} on Stellar DEX${built.addedTrustline ? " (added USDC trustline)" : ""}`,
    };
  } else {
    throw new HttpError(400, "action must be supply, withdraw, collateral, borrow, repay, trade, trustline or liquidate");
  }

  if (mode === "demo") {
    tx.sign(DEMO_KEYPAIR);
    const r = await submitTx(tx);
    const row = appendLog({ user, mode, ...log, hash: r.hash, status: r.status });
    return { done: true, ...r, log: row };
  }
  return { done: false, xdr: tx.toXDR(), networkPassphrase: NETWORK, log };
}

// Account activity, read from Stellar. Horizon already keeps every operation an
// account took part in, so the feed needs no database of its own and shows the
// same history on every machine, for the demo account and for real wallets.
import { Address, scValToNative, xdr } from "@stellar/stellar-sdk";
import { config } from "./config.js";
import { HttpError } from "./errors.js";
import { DEMO_ACCOUNT, fmtUnits } from "./stellar.js";

const POOL_ASSETS = ["XLM", "USDC"]; // index = the contract's asset id
const trim = (amount) => String(amount).replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "");
const units = (v) => trim(fmtUnits(BigInt(v)));

function decodeCall(op) {
  try {
    const [contract, fn, ...args] = op.parameters.map((p) => xdr.ScVal.fromXDR(p.value, "base64"));
    return {
      contract: Address.fromScVal(contract).toString(),
      fn: scValToNative(fn),
      args: args.map(scValToNative),
    };
  } catch {
    return null;
  }
}

// The pool moves what it really took or paid out, which can be less than the
// amount asked for (a repayment stops at the debt), so prefer the transfer.
const moved = (op, asked) => {
  const change = (op.asset_balance_changes || []).find((c) => c.type === "transfer");
  return change ? trim(change.amount) : units(asked);
};

function describePoolCall(op, pool) {
  const call = decodeCall(op);
  if (!call || call.contract !== pool) return null;
  const { fn, args } = call;
  if (fn === "supply" || fn === "withdraw") {
    const asset = POOL_ASSETS[args[1]];
    const amount = moved(op, args[2]);
    return {
      type: fn,
      asset,
      amount,
      detail: fn === "supply" ? `Supplied ${amount} ${asset} to the pool` : `Withdrew ${amount} ${asset} from the pool`,
    };
  }
  if (fn === "set_collateral") {
    const asset = POOL_ASSETS[args[1]];
    return { type: "collateral", asset, amount: null, detail: `${args[2] ? "Enabled" : "Disabled"} ${asset} as collateral` };
  }
  if (fn === "borrow" || fn === "repay") {
    const amount = moved(op, args[1]);
    return {
      type: fn,
      asset: "USDC",
      amount,
      detail: fn === "borrow" ? `Borrowed ${amount} USDC against collateral` : `Repaid ${amount} USDC`,
    };
  }
  if (fn === "liquidate") {
    const amount = units(args[2]);
    const target = String(args[1]);
    return {
      type: "liquidate",
      asset: "USDC",
      amount,
      detail: `Liquidated ${target.slice(0, 6)}…${target.slice(-4)} (repaid up to ${amount} USDC)`,
    };
  }
  return null;
}

const isUsdc = (code, issuer) => code === "USDC" && issuer === config.usdcIssuer;
const swapAsset = (type, code, issuer) => (type === "native" ? "XLM" : isUsdc(code, issuer) ? "USDC" : null);

/// Turn one Horizon operation into an activity row, or null when it has nothing
/// to do with LedgerLend (other contracts, plain payments, other assets).
export function describeOperation(op, user, pool = config.poolAddress) {
  let row = null;
  if (op.type === "invoke_host_function") {
    row = op.source_account === user ? describePoolCall(op, pool) : null;
  } else if (op.type.startsWith("path_payment") && op.from === user && op.to === user) {
    const pay = swapAsset(op.source_asset_type, op.source_asset_code, op.source_asset_issuer);
    const get = swapAsset(op.asset_type, op.asset_code, op.asset_issuer);
    if (pay && get && pay !== get) {
      const amount = trim(op.source_amount);
      row = { type: "trade", asset: pay, amount, detail: `Swapped ${amount} ${pay} → ${trim(op.amount)} ${get} on Stellar DEX` };
    }
  } else if (op.type === "change_trust" && op.source_account === user && isUsdc(op.asset_code, op.asset_issuer)) {
    const on = Number(op.limit) > 0;
    row = { type: "trustline", asset: "USDC", amount: null, detail: `${on ? "Enabled" : "Removed"} USDC (Circle testnet) in wallet` };
  } else if (op.type === "create_account" && op.account === user) {
    const amount = trim(op.starting_balance);
    row = { type: "faucet", asset: "XLM", amount, detail: `Account created with ${amount} testnet XLM` };
  }
  if (!row) return null;
  return {
    id: op.id,
    ts: Date.parse(op.created_at),
    user,
    mode: user === DEMO_ACCOUNT ? "demo" : "wallet",
    ...row,
    hash: op.transaction_hash,
    status: "SUCCESS", // Horizon lists successful operations only
  };
}

/// Newest LedgerLend actions of an account, straight from Horizon.
export async function readActivity(user, limit = 100) {
  const res = await fetch(`${config.horizonUrl}/accounts/${user}/operations?order=desc&limit=200`, {
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 404) return []; // not on testnet yet
  if (!res.ok) throw new HttpError(502, "Could not read this account's history from Stellar right now");
  const body = await res.json();
  return (body?._embedded?.records || [])
    .map((op) => describeOperation(op, user))
    .filter(Boolean)
    .slice(0, limit);
}

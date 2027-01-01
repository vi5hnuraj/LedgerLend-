#!/usr/bin/env node
// Activity feed tests: Horizon operations in, readable LedgerLend rows out.
//
//   node scripts/test-activity.mjs
//
// The operations below are built like Horizon returns them. No network needed.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describeOperation } from "../backend/src/activity.js";
import { config } from "../backend/src/config.js";
import { DEMO_ACCOUNT } from "../backend/src/stellar.js";

const { Address, Keypair, nativeToScVal, xdr } = createRequire(new URL("../backend/package.json", import.meta.url))("@stellar/stellar-sdk");

const user = Keypair.random().publicKey();
const pool = config.poolAddress;
const addr = (a) => new Address(a).toScVal();
const u32 = (n) => xdr.ScVal.scvU32(n);
const i128 = (n) => nativeToScVal(BigInt(n), { type: "i128" });
const call = (fn, args, extra = {}) => ({
  id: "1",
  type: "invoke_host_function",
  source_account: user,
  created_at: "2026-12-30T14:16:27Z",
  transaction_hash: "ab".repeat(32),
  parameters: [addr(extra.contract || pool), xdr.ScVal.scvSymbol(fn), ...args].map((v) => ({ value: v.toXDR("base64") })),
  asset_balance_changes: extra.moved ? [{ type: "transfer", amount: extra.moved }] : [],
});
const swap = (over = {}) => ({
  id: "2", type: "path_payment_strict_send", from: user, to: user, created_at: "2026-12-30T14:16:32Z", transaction_hash: "cd".repeat(32),
  source_asset_type: "credit_alphanum4", source_asset_code: "USDC", source_asset_issuer: config.usdcIssuer, source_amount: "1.9574034",
  asset_type: "native", amount: "2.0500000", ...over,
});

let passed = 0;
const test = (name, fn) => { fn(); passed += 1; console.log(`  ok  ${name}`); };
const row = (op, who = user) => describeOperation(op, who);

test("supply: asset and amount come from the call", () => {
  const r = row(call("supply", [addr(user), u32(0), i128(50_000_000)], { moved: "5.0000000" }));
  assert.deepEqual([r.type, r.asset, r.amount, r.detail], ["supply", "XLM", "5", "Supplied 5 XLM to the pool"]);
  assert.equal(r.mode, "wallet");
  assert.equal(r.hash, "ab".repeat(32));
});
test("withdraw: asset id 1 is USDC", () => {
  const r = row(call("withdraw", [addr(user), u32(1), i128(9_999_999)], { moved: "0.9999999" }));
  assert.deepEqual([r.type, r.asset, r.amount], ["withdraw", "USDC", "0.9999999"]);
});
test("repay: shows what was really paid, not what was asked", () => {
  assert.equal(row(call("repay", [addr(user), i128(1_000_000_000)], { moved: "41.7500000" })).amount, "41.75");
});
test("borrow without a balance change falls back to the call", () => {
  assert.equal(row(call("borrow", [addr(user), i128(300_000_000)])).amount, "30");
});
test("collateral on and off", () => {
  const args = (on) => [addr(user), u32(0), xdr.ScVal.scvBool(on)];
  assert.equal(row(call("set_collateral", args(true))).detail, "Enabled XLM as collateral");
  assert.equal(row(call("set_collateral", args(false))).detail, "Disabled XLM as collateral");
});
test("liquidation names the account", () => {
  const target = Keypair.random().publicKey();
  const r = row(call("liquidate", [addr(user), addr(target), i128(20_000_000)]));
  assert.ok(r.detail.includes(target.slice(0, 6)) && r.detail.includes("2 USDC"));
});
test("swap in both directions", () => {
  assert.equal(row(swap()).detail, "Swapped 1.9574034 USDC → 2.05 XLM on Stellar DEX");
  const sell = swap({ source_asset_type: "native", source_asset_code: undefined, source_amount: "100.0000000", asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: config.usdcIssuer, amount: "139.8788738" });
  assert.deepEqual([row(sell).asset, row(sell).amount], ["XLM", "100"]);
});
test("unrelated operations are left out", () => {
  assert.equal(row(call("supply", [addr(user), u32(0), i128(1)], { contract: config.oracleAddress })), null);
  assert.equal(row(swap({ to: Keypair.random().publicKey() })), null);
  assert.equal(row(swap({ source_asset_issuer: Keypair.random().publicKey() })), null);
  assert.equal(row({ type: "payment", to: user, amount: "1" }), null);
  assert.equal(row({ type: "invoke_host_function", source_account: user, parameters: [{ value: "junk" }] }), null);
});
test("faucet and trustline", () => {
  const base = { id: "3", created_at: "2026-12-29T09:20:31Z", transaction_hash: "ef".repeat(32) };
  assert.equal(row({ ...base, type: "create_account", account: user, starting_balance: "10000.0000000" }).amount, "10000");
  assert.equal(row({ ...base, type: "change_trust", source_account: user, asset_code: "USDC", asset_issuer: config.usdcIssuer, limit: "922337203685.4775807" }).type, "trustline");
});
test("the demo account is marked as demo", () => {
  assert.equal(row({ id: "4", type: "create_account", account: DEMO_ACCOUNT, starting_balance: "1.0", created_at: "2026-12-29T09:20:31Z" }, DEMO_ACCOUNT).mode, "demo");
});
console.log(`\n${passed} activity tests passed`);

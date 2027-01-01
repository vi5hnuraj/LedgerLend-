#!/usr/bin/env node
// Tests for the "Max" amounts on the Lend page (frontend/src/limits.js).
import assert from "node:assert/strict";
import { maxAmount, spendable } from "../frontend/src/limits.js";

let passed = 0;
const test = (name, fn) => { fn(); passed += 1; console.log(`  ✓ ${name}`); };
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} is not ${b}`);

const XLM = { symbol: "XLM", priceUsd: 1.5, ltvPct: 65 };
const USDC = { symbol: "USDC", priceUsd: 1, ltvPct: 80, available: "159.2556332" };
// 200 XLM at $1.50 is $300 of collateral: it can carry $195, and $40 is borrowed.
const account = {
  wallet: { XLM: "100", USDC: "50" }, spendable: { XLM: "97.5", USDC: "50" },
  supplied: { XLM: "200", USDC: "10" }, collateral: { XLM: true, USDC: false },
  debt: "40", debtUsd: 40, borrowPower: "155", borrowPowerUsd: 155,
};

test("supply leaves the XLM reserve in the wallet", () => {
  assert.equal(maxAmount("supply", { account, sym: "XLM", reserve: XLM }), 97.5);
  assert.equal(maxAmount("supply", { account, sym: "USDC", reserve: USDC }), 50);
});
test("an account view without the reserve falls back to the balance", () => assert.equal(spendable({ wallet: { XLM: "7" } }, "XLM"), 7));
test("withdraw stops where the loan reaches the borrow limit", () => {
  const x = maxAmount("withdraw", { account, sym: "XLM", reserve: XLM });
  near(x, 155 / (1.5 * 0.65));
  near((200 - x) * 1.5 * 0.65, 40);
});
test("withdraw gives everything back when nothing is borrowed", () => {
  assert.equal(maxAmount("withdraw", { account: { ...account, debt: "0", debtUsd: 0 }, sym: "XLM", reserve: XLM }), 200);
});
test("supply that is not collateral is not held back by the loan", () => assert.equal(maxAmount("withdraw", { account, sym: "USDC", reserve: USDC }), 10));
test("withdraw never asks for more USDC than the pool holds", () => {
  const rich = { ...account, supplied: { XLM: "0", USDC: "500" }, debt: "0", debtUsd: 0 };
  near(maxAmount("withdraw", { account: rich, sym: "USDC", reserve: USDC }), 159.2556332);
});
test("borrow is the account's limit, just under it", () => assert.equal(maxAmount("borrow", { account, reserve: USDC }), 154.99));
test("borrow never asks for more USDC than the pool holds", () => {
  assert.equal(maxAmount("borrow", { account: { ...account, borrowPower: "187.2591" }, reserve: USDC }), 159.25);
});
test("repay covers interest still being added, within the wallet", () => {
  near(maxAmount("repay", { account, reserve: USDC }), 40.001);
  assert.equal(maxAmount("repay", { account: { ...account, debt: "80" }, reserve: USDC }), 50);
  assert.equal(maxAmount("repay", { account: { ...account, debt: "0" }, reserve: USDC }), 0);
});
test("no account, no limit to show", () => assert.equal(maxAmount("supply", { account: null, sym: "XLM", reserve: XLM }), 0));

console.log(`\n${passed} limit tests passed`);

#!/usr/bin/env node
// LedgerLend chart study tests.
//
//   node scripts/test-indicators.mjs
//
// Pure unit tests of frontend/src/trade/indicators.js. No network.
import assert from "node:assert/strict";
import { sma, ema, bollinger, STUDIES } from "../frontend/src/trade/indicators.js";

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≈ ${b}`);
const tests = {
  "sma is null until the period fills, then a rolling mean": () =>
    assert.deepEqual(sma([1, 2, 3, 4, 5], 3), [null, null, 2, 3, 4]),
  "ema is seeded with the sma and then weights the newest value": () =>
    assert.deepEqual(ema([1, 2, 3, 4, 8], 3), [null, null, 2, 3, 5.5]),
  "bollinger bands sit two standard deviations around the mean": () => {
    const { upper, lower } = bollinger([2, 4, 4, 4, 5, 5, 7, 9], 8, 2);
    assert.equal(upper[6], null);
    close(upper[7], 9);
    close(lower[7], 1);
  },
  "a flat series has zero-width bands": () => {
    const { upper, lower } = bollinger([3, 3, 3], 3, 2);
    close(upper[2], 3);
    close(lower[2], 3);
  },
  "fewer bars than the period gives no values": () => {
    assert.deepEqual(sma([1, 2], 3), [null, null]);
    assert.deepEqual(ema([1, 2], 3), [null, null]);
  },
  "every study returns one value per bar": () => {
    const closes = Array.from({ length: 60 }, (_, i) => i + 1);
    for (const s of STUDIES) for (const line of s.lines(closes)) assert.equal(line.length, 60);
  },
};

let failed = 0;
for (const [name, fn] of Object.entries(tests)) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
  } catch (e) {
    failed += 1;
    console.error(`  ✗ ${name}\n    ${e.message}`);
  }
}
console.log(`\n${Object.keys(tests).length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

// The most each lending action can use right now, so "Max" always goes through.
// Pure functions: the numbers come from the account and the pool's reserves.

const num = (v) => Math.max(0, Number(v) || 0);

/// What the wallet can send. Stellar keeps a small XLM reserve in every account
/// and fees are paid in XLM, so that part of the balance cannot be used.
export const spendable = (account, sym) => num(account?.spendable?.[sym] ?? account?.wallet?.[sym]);

const maxSupply = ({ account, sym }) => spendable(account, sym);

/// With a loan open, collateral can leave until the loan reaches the borrow
/// limit. That keeps a margin above the price at which it could be liquidated.
function maxWithdraw({ account, sym, reserve }) {
  let most = num(account.supplied?.[sym]);
  if (num(account.debtUsd) > 0 && account.collateral?.[sym]) {
    const powerPerToken = num(reserve?.priceUsd) * (num(reserve?.ltvPct) / 100);
    most = powerPerToken > 0 ? Math.min(most, num(account.borrowPowerUsd) / powerPerToken) : 0;
  }
  // XLM is never lent out, so only USDC can be short in the pool.
  return reserve?.available == null ? most : Math.min(most, num(reserve.available));
}

/// The lower of the account's limit and the USDC left in the pool, in whole
/// cents: interest lowers the limit a little every second.
function maxBorrow({ account, reserve }) {
  const most = Math.min(num(account.borrowPower) - 0.001, num(reserve?.available));
  return Math.max(0, Math.floor(most * 100) / 100);
}

/// Slightly more than the debt, to cover interest added before the transaction
/// lands. The pool only takes what is owed, so this closes the loan completely.
function maxRepay({ account }) {
  const debt = num(account.debt);
  return debt > 0 ? Math.min(debt + 0.001, spendable(account, "USDC")) : 0;
}

const MAX = { supply: maxSupply, withdraw: maxWithdraw, borrow: maxBorrow, repay: maxRepay };

export const maxAmount = (action, args) => (args.account && MAX[action] ? MAX[action](args) : 0);

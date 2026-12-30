# LedgerLend Contracts (Soroban)

`lending-pool` is the LedgerLend lending pool contract for Stellar Testnet. It supports XLM + USDC supply, collateral, USDC borrowing, repayment, withdrawal and liquidation, and values XLM by calling **LedgerVM's** on-chain price contract (`fresh_price()`).

## Build & Test

```bash
stellar contract build                 # target/wasm32v1-none/release/lending_pool.wasm
cargo test -p lending-pool             # 17 unit tests
```

## Interface

- `__constructor(admin, oracle, xlm, usdc)`
- `set_oracle(admin, oracle)`
- `config()`, `price()`, `reserves()`
- `supply(user, asset, amount)`, `withdraw(user, asset, amount)`
- `set_collateral(user, asset, enabled)`
- `borrow(user, amount)`, `repay(user, amount)`
- `liquidate(liquidator, user, amount)` — repays at most the enabled collateral value plus the 5% bonus; only enabled collateral is seized
- `account(user)`, `health(user)`, `debt_of(user)`, `supplied_balance(user, asset)`

Amounts are 7-decimal token units; indices use 1e18; XLM price uses LedgerVM's 14-decimal fixed point.

## Risk Parameters

| Asset | Collateral | Max LTV | Liquidation threshold | Bonus |
|---|---|---|---|---|
| XLM | yes | 65% | 75% | 5% |
| USDC | yes | 80% | 85% | 5% |

See `../deployments/testnet.json` for deployed addresses.

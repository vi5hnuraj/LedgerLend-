# LedgerLend — Security & Risk Management

## 1. Price Security (LedgerVM)

- **No trusted price server.** XLM/USDC prices come from LedgerVM, a RISC Zero zkVM oracle. A guest program checks Stellar validator signatures and computes the SDEX TWAP/VWAP from signed ledger data.
- **Proof-verified acceptance.** LedgerVM's price contract accepts a price only with a valid Groth16 proof and a public journal inside configured limits (pair, ledger window, trade count, TWAP band). The Groth16 proof is verified by LedgerVM's verifier contract on Stellar.
- **On-chain enforcement and freshness.** LedgerLend's pool calls `fresh_price()` on the LedgerVM price contract for every price-dependent action. **LedgerVM enforces price freshness inside `fresh_price()`**: it reverts when the stored price is stale or unavailable, so borrowing and liquidation fail. LedgerLend does **not** independently enforce a maximum price age. Its own `read_price()` checks reject non-positive TWAP/VWAP values and a TWAP/VWAP deviation greater than 10% (`MAX_TWAP_VWAP_DEVIATION_BPS`).
- **Unaffected actions during an oracle outage.** `repay` does not read the oracle, so borrowers can always repay. `withdraw` reads the oracle only when the account has debt; with no debt, a withdrawal is allowed while the oracle is unavailable.
- **USDC peg.** USDC is valued at $1 in the first market. If the USDC peg breaks, parameters must be reviewed before adding more markets.

## 2. Contract Controls (`lending-pool`)

- **Admin-only configuration.** Only the admin can change the oracle address (`set_oracle`). Risk parameters are compile-time constants in the contract.
- **Health checks.** Withdraw and collateral toggles fail if they would push the health factor below 1. Borrow fails above the LTV limit or below the minimum health.
- **Liquidation.** Only accounts with health < 1.00 can be liquidated. The liquidator repays USDC debt and seizes **enabled** collateral worth the repaid value plus a 5% bonus, XLM first then USDC. The repayment is capped at `collateral value / 1.05`, so a liquidator never pays more than the collateral can cover. Non-collateral supply is never seized. Self-liquidation is rejected.
- **Interest math.** 1e18-scale liquidity and borrow indices, 7-decimal token amounts, checked arithmetic. Interest accrues to USDC suppliers from USDC borrowers.
- **Unit tests.** 17 contract tests cover price reading, supply/collateral/borrow/repay/withdraw, collateral toggles vs health, interest accrual, liquidation with XLM and USDC collateral, repayment capping and non-collateral protection, insufficient pool liquidity, stale oracle behaviour for borrow and liquidation separately, TWAP/VWAP deviation rejection and its boundary, zero/negative/over-balance amounts, smallest-unit boundaries, and authorization / self-liquidation edge cases.

## 3. Backend Controls

- **Pre-flight validation.** Every action checks inputs (positive amount, 7-decimal precision), available wallet/supplied balance, borrow limit, health factor and liquidity before a transaction is built, and the transaction is then **simulated against testnet RPC** — a contract rejection comes back as HTTP 400/502 with the contract's own message instead of a failed transaction.
- **Read-only chain access.** The backend builds and simulates Soroban transactions and submits them, but holds no user keys: Demo mode signs with a dedicated testnet keypair, wallet mode returns XDR for your wallet to sign. It does not custody funds.
- **No secrets in the repo.** `.env` files are gitignored; no private keys are required for the default backend configuration.

## 4. Frontend Controls

- Wallet connection uses Stellar Wallets Kit (Freighter, xBull, Varial, Lobstr and others). Addresses are validated as Stellar public keys (`G…`, 56 chars) before use.
- The Demo account is explicitly labelled; every action it takes is a real Stellar testnet transaction whose hash appears in Activity.
- No private keys or secrets are stored in the browser.

## 5. Honest Limitations (Read Before Judging Security)

- **Deployed build matches this source.** The testnet pool `CAHDDD47ICAXNEDNUSWCPA3RGE2L5ZHM6YYSQ4ZXO3KTV53T26XYANJW` was redeployed on 2026-12-30 (deploy tx `1f8a75abb111a36c0428e0f8c54873599d636b78555f8c5d2871d0ebbd97b13b`). It includes the liquidation repayment cap, the enabled-collateral-only seizure rule and the no-debt withdraw fix. It is still unaudited and testnet only.
- **The Activity feed is a local log, not a ledger of record.** `backend/data/txlog.json` stores the hashes of transactions submitted through LedgerLend so the UI can list them. Balances, positions and health are always read from the deployed pool contract; deleting that file changes nothing on-chain. Do not treat it as a production lending protocol.
- **Proof explorer checks are local.** The browser/backend checks journal digest, selector, image ID, schema and limits. Full Groth16 verification happens only in LedgerVM's verifier contract.
- **Testnet only.** No audits have been performed. Not financial advice, not production ready.
- **Planned work:** tokenized stocks with a trustworthy price source, deeper order-book/candle history for coarse intervals, and an independent review.

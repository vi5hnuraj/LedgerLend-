# LedgerLend — Stellar-native DeFi lending with proof-verified prices

**Tagline:** *Supply. Borrow. Prove the price.*

LedgerLend is a **Zona/Peridot-style lending and borrowing market built on Stellar**, with one twist that neither of them has: the XLM/USDC price used to value your collateral is not taken from a trusted server — it is calculated and **cryptographically proven** by **[LedgerVM](https://github.com/aagneye/ledgerVM)**, a zero-knowledge verifiable price oracle for Stellar.

You connect a Stellar wallet, supply XLM or USDC, enable collateral, borrow USDC against it, repay, withdraw, trade on the Stellar DEX, and watch your health factor — while the price behind every one of those decisions is verifiable on-chain.

> **Built for [Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail)** — ZK + oracles + DeFi on Stellar.
> **Network:** Stellar **Testnet** (`Test SDF Network ; September 2015`). Testnet XLM and Circle testnet USDC have no real value.

---

## 1. What actually runs (read this first)

Everything in this table was checked by running it, not by reading code.

| Part | Status | Evidence |
|---|---|---|
| Soroban `lending-pool` contract | **Live on testnet** | `CAJQELXZ…34TKZ`, deploy tx `ee0508188ce97cab…6768ab85` |
| Contract unit tests (17) | **Pass** | `npm run test` → supply/borrow/repay/withdraw, interest, liquidation, liquidity and oracle guards, invalid amounts, authorization |
| LedgerVM oracle on testnet | **Live** | price contract `CA2OE3AH…EQLE`, verifier `CACIYXDY…P6GU` |
| Pool reads the live LedgerVM price on-chain | **Verified** | `stellar contract invoke … -- price` returns TWAP `156592268940953`, journal `1ce608b6b9…75cd6e` |
| Frontend (Trade / Lend / Positions / Activity / Proofs) | **Runs** | `npm run demo` → http://localhost:5173 |
| Every UI action is a **real testnet transaction** | **Yes** | Demo mode signs with a testnet demo key; wallet mode (Stellar Wallets Kit: Freighter, xBull, Varial, Lobstr…) returns an XDR for your wallet to sign. Hashes land in Activity. |
| Stellar DEX market (order book, depth, trades, swap) | **Live** | Horizon `order_book` + `trades` for XLM/USDC, path-payment swaps with slippage protection |
| Proof explorer | **Local integrity checks** | journal decode, digest, selector, image ID, schema, limits. The **full Groth16 verification happens on-chain** in LedgerVM's verifier contract. |
| Tokenized stocks | **Not built** | Needs supported Stellar stock tokens and a stock-price source LedgerVM can prove. See §7. |

**Honest limits:** this is testnet software with no audit, not financial advice, and not production ready. Where something is mocked or unfinished, it is labelled in the UI and in §7.

---

## 2. How to run

**Prerequisites:** Node.js ≥ 22, npm ≥ 10, network access to Stellar Testnet. (Rust + Stellar CLI 30 only if you want to build or redeploy the contract.)

```bash
git clone https://github.com/vi5hnuraj/LedgerLend-.git
cd LedgerLend-

npm install          # also installs backend/ and frontend/ deps
npm run demo         # starts the API and the web app
```

Then open **http://localhost:5173**.

`npm run demo` prints both URLs and stops both processes on `Ctrl+C`. If port `8787` or `5173` is already in use, the demo stops with a clear error. Run it on other ports with `PORT=8899 WEB_PORT=5180 npm run demo`; the frontend is pointed at the chosen API port automatically. Prefer separate terminals? Use `npm run dev:backend` (API on `:8787`) and `npm run dev` (web on `:5173`).

**Two-minute tour**

1. Click **Demo** in the nav (zero setup, a real funded testnet account) — or connect a Stellar wallet (Freighter, xBull, Varial, Lobstr…).
2. **Lend** → supply XLM → **enable as collateral** → **borrow USDC**.
3. **Positions** → check collateral value, borrowing power, health factor and the XLM price at which you would be liquidated.
4. **Trade** → buy/sell XLM against USDC on the Stellar DEX, with a live order book and depth.
5. **Activity** → every action with its real Stellar transaction hash.
6. **Proofs** → the live LedgerVM oracle state plus a proof explorer for real LedgerVM proof artifacts.

Optional configuration lives in `backend/.env` (see `backend/.env.example`); the defaults point at public testnet endpoints and the deployed contracts. Run `./scripts/check-env` to validate your machine.

---

## 3. Risk parameters

| Asset | Collateral | Max LTV | Liquidation threshold | Liquidation bonus | Price source |
|---|---|---|---|---|---|
| XLM | Yes (collateral only) | 65% | 75% | 5% | LedgerVM `fresh_price()` TWAP |
| USDC | Yes | 80% | 85% | 5% | $1 peg |

- Borrow rate: `2% + utilisation / 5`. Supply rate for USDC: `borrow rate × utilisation`. XLM pays no supply interest.
- Health factor = `collateral value × liquidation threshold / debt`. Below `1.00` the account is liquidatable.
- Borrowing and liquidation are **blocked when the LedgerVM price is stale or missing**. LedgerVM enforces price freshness inside `fresh_price()`; LedgerLend relies on that call reverting, and its own `read_price()` also rejects non-positive TWAP/VWAP values and a TWAP/VWAP deviation above 10%. LedgerLend does **not** independently enforce a maximum price age.

---

## 4. The LedgerVM integration (the actual innovation)

A lending market is only as trustworthy as the price it marks collateral with. Most oracles ask you to trust a reporter. LedgerVM does not:

1. **Authenticated inputs.** A RISC Zero zkVM guest program verifies **Stellar validator signatures** over ledger data and reads the SDEX trade history for XLM/USDC.
2. **Deterministic computation.** It computes the TWAP and VWAP over a defined ledger window inside the zkVM.
3. **Proof.** It emits a **Groth16 proof** whose public journal contains the pair, ledger window, trade count, TWAP, VWAP and volumes.
4. **On-chain verification.** LedgerVM's Soroban verifier contract verifies the proof; the price contract accepts it only if the journal is inside configured limits (pair, window, trade count, TWAP band) and the proof is fresh.
5. **Consumption.** LedgerLend's pool calls `fresh_price()` and refuses to borrow or liquidate when that call fails. LedgerVM enforces freshness; LedgerLend adds its own positive-price and TWAP/VWAP deviation checks.

LedgerLend adds the last mile: **collateral valuation, borrowing limits, health factors and liquidation all read that verified price**, and the UI exposes the raw evidence — journal digest, checkpoint ID, ledger range, trade count — in the **Proofs** explorer so anyone can independently check what price was used and when.

```text
Stellar ledger (signed)
   └─▶ RISC Zero zkVM guest (LedgerVM) ──▶ Groth16 proof + public journal
                                              └─▶ LedgerVM verifier contract (Soroban)
                                                    └─▶ LedgerVM price contract: fresh_price()
                                                          └─▶ LedgerLend lending-pool: valuation, LTV, health, liquidation
                                                                └─▶ Trade ticket, Lend, Positions, Proofs (UI)
```

---

## 5. Architecture & tech stack

```text
ledgerlend/
├── contracts/                      # Soroban (Rust) workspace
│   ├── lending-pool/src/lib.rs     # pool + 17 unit tests
│   └── deployments/testnet.json    # deployed contract addresses
├── backend/                        # Node.js API (port 8787)
│   ├── src/stellar.js              # Soroban RPC / Horizon reads, tx building & submission, DEX book + swaps
│   ├── src/lending.js              # views (market/account), action preparation, activity log
│   ├── src/ledgerVm.js             # LedgerVM proof artifacts, journal decode, integrity checks
│   ├── src/server.js               # REST API
│   └── data/proofs/                # real LedgerVM proof artifacts (Apache-2.0)
├── frontend/                       # Vite + React + vanilla CSS
│   └── src/                        # Trade, Lend, Positions, Activity, Proofs, wallet, API
├── docs/                           # architecture, deployment, development, security
├── scripts/                        # demo runner, check-env, verify-project
└── package.json                    # npm run demo / test / build / verify
```

- **Contracts:** Rust, Soroban SDK 30, Stellar CLI 30 (`stellar contract build`).
- **Oracle:** [LedgerVM](https://github.com/aagneye/ledgerVM) — RISC Zero zkVM `3.2.0`, Groth16 proof verified by its own Soroban verifier.
- **Backend:** Node.js ≥ 22, `@stellar/stellar-sdk` 17 (Soroban RPC simulation for reads, Horizon for balances/order book/trades/submit), `dotenv`.
- **Frontend:** Vite 5, React 18, React Router 7, `lightweight-charts`, `@creit.tech/stellar-wallets-kit`.
- **Network:** Stellar Testnet, Soroban RPC `https://soroban-testnet.stellar.org`, Horizon `https://horizon-testnet.stellar.org`.

### Deployed on Stellar Testnet

| Contract | Address |
|---|---|
| Lending pool (LedgerLend) | `CAJQELXZEWFHICIFCE7O5P7E375QGD5TFUZXADXV7WJ7QTPDI4S34TKZ` |
| LedgerVM price contract | `CA2OE3AHOD3H5OYHA7Z7HMWNT74UFEUBJKWJV2SIWBDKY62LQPLREQLE` |
| LedgerVM Groth16 verifier | `CACIYXDY3GE5LRLNF3YF2BUCZLNSU2H3XE4PMZCEKVJLAZFKZ6LOP6GU` |
| XLM Stellar Asset Contract | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |
| USDC Stellar Asset Contract | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |

- Pool deploy tx: `ee0508188ce97cab032bc3ce0373e62965cb81694d63b8ac55c532616768ab85`
- LedgerVM accepted proof tx: `950797e5241f3e5be4d0e3d5d3abab9a27f02e4e19d763811b32c505aeff4b5d` (ledger `6498792`)
- Explorer: <https://stellar.expert/explorer/testnet>

Details in [`docs/deployment.md`](docs/deployment.md).

---

## 6. Tests & verification

```bash
npm run test      # cargo test -p lending-pool (17 contract tests)
npm run compile   # stellar contract build (WASM)
npm run build     # frontend production build
npm run verify    # contract tests + backend syntax check + frontend build
./scripts/check-env
```

---

## 7. Honest limits & roadmap

- **Tokenized stocks are not implemented.** They need (a) supported Stellar stock tokens and (b) a stock-price data source that LedgerVM can actually prove. The first validated market is **XLM + USDC**; the UI says so rather than pretending.
- **Testnet only.** No audit, no mainnet deployment, testnet assets only.
- **The deployed pool is an earlier build than this source.** The liquidation repayment cap and the no-debt withdraw fix are in `contracts/lending-pool/src/lib.rs` and covered by unit tests, but the contract on testnet was not redeployed. See `docs/security.md` §5.
- **Proof explorer checks are local** (journal digest, selector, image ID, schema, limits). Full Groth16 verification runs in LedgerVM's verifier contract on Stellar — that is the authoritative check, and the UI links to it.
- **Wallet connection uses Stellar Wallets Kit** (Freighter, xBull, Varial, Lobstr and others). Wallets locked to mainnet cannot sign for this testnet build.
- The demo account key is **derived deterministically from a fixed string** and exists only to sign testnet transactions in Demo mode. Never use that derivation pattern for anything of value.

---

## 8. Credits & License

- **LedgerLend** — MIT License, see [LICENSE](LICENSE).
- **LedgerVM** — [github.com/aagneye/ledgerVM](https://github.com/aagneye/ledgerVM), Apache-2.0. Proof artifact JSON files in `backend/data/proofs/` are copied from LedgerVM for the proof explorer.
- Product shape inspired by **[Zona](https://github.com/zona-hk/zona-public)** and **[Peridot](https://github.com/PeridotFinance/PeridotV2-Robinhood)** — lending, borrowing and a DEX ticket — re-implemented for Stellar with a verifiable oracle.
- Stellar, Soroban, Freighter and LedgerVM are the property of their respective owners.

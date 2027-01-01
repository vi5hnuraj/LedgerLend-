# LedgerLend — System Architecture

LedgerLend is a Stellar-native DeFi lending platform that values collateral with **LedgerVM**, a zero-knowledge verifiable price oracle. It combines a lending market with a Stellar DEX trade ticket, and makes the price behind every decision independently checkable.

```mermaid
flowchart TB
    subgraph Client["User & Client Layer"]
        U["User"]
        W["Stellar wallet / Demo account"]
        FE["Vite + React frontend\n/trade /lend /positions /activity /proofs"]
    end

    subgraph Backend["LedgerLend Backend (Node.js, :8787)"]
        API["REST API"]
        TX["Transaction builder\n(prepare → sign → submit)"]
        DEX["Stellar DEX reader\norder book / trades / swap quote"]
        PROOF["LedgerVM proof explorer"]
        LOG["Activity reader\naccount operations"]
    end

    subgraph Stellar["Stellar Testnet"]
        POOL["LedgerLend LendingPool (Soroban)\nCAHDDD47…ANJW"]
        PRICE["LedgerVM Price Contract (Soroban)\nCA2OE3AH…EQLE"]
        VER["LedgerVM Groth16 Verifier\nCACIYXDY…P6GU"]
        SAC["XLM SAC / USDC SAC"]
        HZN["Horizon\nbalances / order book / trades / submit"]
        RPC["Soroban RPC\nsimulate / send / getTransaction"]
    end

    U --> FE
    W --> FE
    FE -->|"REST /api/*"| API
    API --> TX
    API --> DEX
    API --> PROOF
    API --> LOG
    TX -->|"simulate + assemble"| RPC
    TX -->|"classic ops (swap, trustline)"| HZN
    TX -->|"invoke contract"| POOL
    DEX --> HZN
    LOG --> HZN
    RPC -->|"simulate: fresh_price()"| PRICE
    RPC -->|"simulate: price(), reserves(), account()"| POOL
    POOL -->|"invoke fresh_price()"| PRICE
    PRICE -->|"verify(seal, image_id, journal)"| VER
    POOL --> SAC
    PROOF -->|"reads proof JSON artifacts"| PROOF
```

## 1. Layers

### 1.1 Soroban lending pool (`contracts/lending-pool`)
Implements the on-chain lending market for the first market (XLM + USDC):

- **Config:** admin, oracle address, per-asset risk parameters, reserve factors.
- **`supply` / `withdraw`:** 7-decimal token amounts, 1e18-scale liquidity and borrow indices.
- **`set_collateral`:** toggles an asset as collateral; blocking a toggle that would break health.
- **`borrow` / `repay`:** USDC loans against enabled XLM/USDC collateral. Borrow checks LTV and health; the price is read from LedgerVM.
- **`liquidate`:** when health < 1.00, a liquidator repays USDC debt and seizes collateral worth the repaid value plus a 5% bonus.
- **`price` / `fresh_price`:** the pool calls `env.invoke_contract::<LedgerVmPrice>(oracle, "fresh_price")`. LedgerVM enforces price freshness inside `fresh_price()`; the pool's `read_price()` rejects non-positive TWAP/VWAP values and a TWAP/VWAP deviation above 10%. The pool does not enforce a maximum price age itself.
- **Risk params (mirrored in backend):** XLM LTV 65% / liq threshold 75% / bonus 5%; USDC LTV 80% / threshold 85% / bonus 5%.
- **Rates:** USDC borrow APR = `2% + utilisation / 5`; USDC supply APR = `borrow APR × utilisation`; XLM is collateral only.
- **Tests:** 17 unit tests cover price reading, supply/collateral/borrow/repay/withdraw, collateral toggle vs health, interest accrual, liquidation (XLM and USDC collateral, repayment cap, non-collateral protection), insufficient liquidity, stale-oracle blocking for borrow and liquidation, TWAP/VWAP deviation, invalid amounts, smallest-unit boundaries and authorization checks.

### 1.2 LedgerVM oracle ([github.com/aagneye/ledgerVM](https://github.com/aagneye/ledgerVM))
- A **RISC Zero zkVM guest** validates Stellar validator signatures and computes the SDEX TWAP/VWAP for XLM/USDC.
- The **price contract** accepts a Groth16 proof + public journal only if the journal is inside the configured limits (pair, ledger window, trade count, TWAP band), then calls the **verifier contract** to verify the proof. Accepted prices are stored on-chain.
- `fresh_price()` returns a `Price` struct including `twap`, `vwap`, ledger window, trade count, base/quote volume, checkpoint ID, `journal_digest` and `accepted_at`. Prices are 14-decimal fixed point.
- LedgerLend's backend reads the live price from the LedgerVM price contract via Soroban RPC simulation, and the deployed pool reads the same contract on-chain.

### 1.3 Backend (`backend/`)
Node.js REST API on port 8787. **Reads are live chain reads; writes are real testnet transactions.**

| Route | Purpose |
|---|---|
| `GET /api/health` | Health, network, price/pool/oracle/verifier addresses |
| `GET /api/config` | Frontend bootstrap: contracts, assets, oracle metadata |
| `GET /api/price` | Live LedgerVM price (cached ~20 s) |
| `GET /api/markets?user=` | Reserves, rates, totals and the user's account view |
| `GET /api/account?user=` | Account positions, health, liquidation price |
| `GET /api/history?user=` | Activity log of transactions submitted through LedgerLend |
| `GET /api/trade/market` | XLM/USDC order book, best bid/ask, spread, depth within 5% of the price, 24h stats, recent trades |
| `GET /api/trade/quote?side=&amount=` | Walk-the-book swap quote |
| `GET /api/proofs`, `GET /api/proofs/:id` | LedgerVM proof list / decoded detail |
| `POST /api/prepare` | Build + simulate an action, return an XDR for the wallet to sign |
| `POST /api/submit` | Submit a signed XDR (Soroban RPC or Horizon) and log it |
| `POST /api/fund` | Fund an account with testnet XLM via Friendbot |

Actions: `supply`, `withdraw`, `collateral`, `borrow`, `repay`, `liquidate`, `trustline`, `trade`.

- **`stellar.js`** — Soroban RPC simulation reads (`fresh_price()`, `price()`, `reserves()`, `account()`), Horizon reads (balances, order book, trades), transaction building (contract calls, `changeTrust`, `pathPaymentStrictSend`), submission and error decoding.
- **`lending.js`** — the read models (`marketView`, `accountView`: collateral value, borrowing power, health factor, liquidation price), action preparation for every action above, and the activity log.
- **`ledgerVm.js`** — decodes the LedgerVM journal and runs local integrity checks on proof artifacts (image ID, selector, RISC Zero release, schema, journal digest, statement limits), plus on-chain acceptance facts.
- **`server.js`** — routing, caching (price ~20 s, reserves ~12 s), validation and error mapping.

### 1.4 Frontend (`frontend/`)
Vite + React single-page app in the LedgerLend design system.

- `/trade` — **trade workspace**: candlestick chart with timeframes, live order book with depth bars, recent trades, buy/sell ticket with quote + slippage + review modal, and tabs for positions and trade history. Settles as a real Stellar DEX path payment.
- `/lend` — market table (XLM, USDC) and action panel (Supply / Withdraw / Borrow / Repay, collateral toggle, faucet). `/lend/xlm` and `/lend/usdc` show asset detail.
- `/positions` — net worth, health factor, collateral value, borrowing power, liquidation price and the live liquidation-risk monitor.
- `/activity` — filterable history of everything you submitted through LedgerLend, with real Stellar transaction hashes.
- `/proofs` — live LedgerVM oracle card + proof explorer.
- Wallet: Stellar Wallets Kit (Freighter, xBull, Varial, Lobstr and others) or the Demo account (`GBGNDFKOD7DU3URUWLG6NA5Q6WSRXWUB47GNOTM2RDKQH5I2WXZZISZY`).

## 2. Data Flow: Price → Lending

1. LedgerVM proves the XLM/USDC TWAP/VWAP from a window of Stellar ledgers.
2. The proof + journal are submitted to LedgerVM's price contract and accepted (on-chain verifier).
3. LedgerLend's backend reads `fresh_price()` over Soroban RPC (with cache) for the UI.
4. LedgerLend's lending pool calls the same `fresh_price()` on-chain. LedgerVM reverts on a stale price, which blocks borrowing and liquidation; LedgerLend adds positive-price and TWAP/VWAP deviation checks.
5. Every write from the UI is prepared by the backend (simulated and assembled), signed by the user's wallet — or the demo key for the demo account — and submitted to testnet.

## 3. Tokenized Stocks (Planned)

Not implemented yet. Tokenized stocks need (a) supported Stellar stock tokens and (b) a trusted stock-price data source LedgerVM can prove. The first market is XLM + USDC until that is validated.

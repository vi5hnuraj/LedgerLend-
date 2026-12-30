# LedgerLend — Local Development Guide

## 1. Prerequisites

- **Node.js** ≥ 22.0.0 and npm
- A Stellar wallet such as **Freighter** browser extension (optional — you can use the Demo account)
- For contracts only: **Rust** (stable), **Stellar CLI** 30+
- Network access to Stellar Testnet RPC (`https://soroban-testnet.stellar.org`)

## 2. Setup

```bash
git clone https://github.com/vi5hnuraj/LedgerLend-.git
cd LedgerLend-

(cd backend && npm install)
(cd frontend && npm install)

cp backend/.env.example backend/.env
./scripts/check-env
```

Contract build (optional, requires Rust + Stellar CLI):

```bash
cd contracts
stellar contract build
cargo test -p lending-pool
```

## 3. Run Locally

```bash
# Terminal 1 — backend API (http://127.0.0.1:8787)
PORT=8787 npm run dev:backend

# Terminal 2 — frontend (http://localhost:5173)
npm run dev
```

Open `http://localhost:5173`.

> The backend reads `PORT` from the environment first, then `backend/.env`. If your shell exports another `PORT`, pass `PORT=8787` explicitly.
>
> If port `8787` or `5173` is already in use, the demo stops with a clear error instead of starting half way. Pick other ports and point the frontend at the API:
>
> ```bash
> PORT=8899 WEB_PORT=5180 npm run demo
> # or, with separate terminals:
> PORT=8899 npm run dev:backend
> VITE_API_URL=http://127.0.0.1:8899 npm run dev -- --port 5180
> ```
>
> `npm run demo` sets `VITE_API_URL` for the frontend automatically from `PORT`.

## 4. Project Layout

```text
contracts/
  Cargo.toml                     # workspace
  lending-pool/src/lib.rs        # pool contract + unit tests
  deployments/testnet.json       # deployed addresses
backend/
  src/config.js                  # env + deployment addresses
  src/stellar.js                 # Soroban RPC reads
  src/ledgerVm.js                # proof artifacts + journal decoding
  src/lending.js                 # on-chain views + transaction preparation
  src/server.js                  # REST API
  src/index.js                   # entry point
  data/proofs/                   # LedgerVM proof artifacts
  data/txlog.json                # Activity feed: real tx hashes (runtime, gitignored)
frontend/
  src/App.jsx                    # layout + routing + data loading
  src/Lend.jsx                   # markets + action panel + asset detail
  src/Portfolio.jsx              # position overview + liquidation risk
  src/Activity.jsx               # transaction history
  src/Proofs.jsx                 # LedgerVM oracle + proof explorer
  src/wallet.js                  # Stellar Wallets Kit + Demo account hook
  src/api.js                     # REST client
scripts/
  check-env                      # toolchain + network check
  verify-project                 # contract tests + frontend build + backend check
```

## 5. Environment Variables

| Variable | Default | Notes |
|---|---|---|
| `PORT` | `8787` | Backend port |
| `SOROBAN_RPC_URL` | `https://soroban-testnet.stellar.org` | Soroban RPC |
| `HORIZON_URL` | `https://horizon-testnet.stellar.org` | Horizon |
| `LENDING_POOL_ADDRESS` | from `contracts/deployments/testnet.json` | Pool contract |
| `LEDGERVM_PRICE_CONTRACT` | testnet price contract | LedgerVM oracle |
| `LEDGERVM_VERIFIER` | testnet verifier | LedgerVM verifier |
| `ADMIN_ADDRESS` | deployment file | Admin address |
| `WEB_PORT` (`npm run demo`) | `5173` | Frontend dev port for the demo runner |
| `VITE_API_URL` (frontend) | `http://localhost:8787` | Backend URL; `npm run demo` sets it from `PORT` |

## 6. How an action reaches the chain

Every UI action is a real Stellar testnet transaction — there is no local ledger of balances.

1. The browser POSTs `{ user, mode, action, ... }` to `/api/prepare`.
2. The backend validates inputs (amount > 0, 7-decimal precision, wallet balance, trustline), builds the Soroban or classic transaction and **simulates it** against testnet RPC. A contract failure (over-borrow, unhealthy withdraw, stale price) returns HTTP 400/502 with the contract's message.
3. **Demo mode:** the backend signs with the demo testnet keypair and submits immediately. **Wallet mode:** the unsigned XDR goes back to the browser, your wallet signs it, and the browser POSTs it to `/api/submit`.
4. On success the tx hash is appended to `backend/data/txlog.json` — the Activity feed reads this file, so every row is a hash you can look up on stellar.expert.

Delete `data/txlog.json` to clear the Activity feed. It never affects balances or positions; those always come from the deployed pool contract.

## 7. Tests & Checks

```bash
npm run test         # cargo test -p lending-pool (17 tests)
npm run compile      # stellar contract build
npm run build        # frontend production build
npm run verify       # cargo tests + frontend build + backend node --check
```

## 8. Troubleshooting

- **Price offline / "LedgerVM price unavailable":** the public testnet RPC may be rate-limited; retry after a few seconds.
- **`stellar` not found:** install Stellar CLI 30+ for contract builds; not needed to run the app.
- **No wallet detected:** use the Demo account; the app works without any extension.
- **Port already in use:** `npm run demo` prints which port is busy and exits. Stop the old process, or run with `PORT=<api-port> WEB_PORT=<web-port> npm run demo`. For separate terminals, set `PORT` on the backend and `VITE_API_URL=http://127.0.0.1:<api-port>` on the frontend.

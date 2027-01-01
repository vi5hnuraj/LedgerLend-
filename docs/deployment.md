# LedgerLend — Deployment & Network Guide

## 1. Network

- **Network:** Stellar Testnet
- **Passphrase:** `Test SDF Network ; September 2015`
- **Soroban RPC:** `https://soroban-testnet.stellar.org`
- **Horizon:** `https://horizon-testnet.stellar.org`
- **Explorer:** `https://stellar.expert/explorer/testnet`

## 2. Deployed Contracts (Stellar Testnet)

Recorded in [`contracts/deployments/testnet.json`](../contracts/deployments/testnet.json).

| Contract | Address |
|---|---|
| LedgerLend LendingPool | `CAHDDD47ICAXNEDNUSWCPA3RGE2L5ZHM6YYSQ4ZXO3KTV53T26XYANJW` |
| LedgerVM Price Contract | `CA2OE3AHOD3H5OYHA7Z7HMWNT74UFEUBJKWJV2SIWBDKY62LQPLREQLE` |
| LedgerVM Groth16 Verifier | `CACIYXDY3GE5LRLNF3YF2BUCZLNSU2H3XE4PMZCEKVJLAZFKZ6LOP6GU` |
| XLM SAC (native) | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` |
| USDC SAC | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |

- **Admin address:** `GCCANLQVWWOUPAUNKCCBMFQWCBJ7W5Z65KB47FJHHMNK6ZRTUBZE7VXW` (stellar CLI key `eqora-admin` (existing testnet key; `ADMIN_SECRET` overrides it), testnet only)
- **USDC issuer:** `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` (Circle testnet USDC)
- **Pool deploy tx:** `1f8a75abb111a36c0428e0f8c54873599d636b78555f8c5d2871d0ebbd97b13b`

### Verified on-chain read

```bash
stellar contract invoke --network testnet --source-account eqora-admin \
  --id CAHDDD47ICAXNEDNUSWCPA3RGE2L5ZHM6YYSQ4ZXO3KTV53T26XYANJW --send no -- price
```

returns the LedgerVM TWAP `156592268940953` (1.56592268940953 USDC per XLM), VWAP `156583414597681`, journal digest `1ce608b6b9d36e1ed2c477c4b0d1771cbc3bac7e27b740125718b3754075cd6e` — i.e. the pool reads the live LedgerVM oracle on-chain.

## 3. LedgerVM Oracle on Testnet

LedgerVM ([github.com/aagneye/ledgerVM](https://github.com/aagneye/ledgerVM)) provides the price:

- **Price contract:** `CA2OE3AHOD3H5OYHA7Z7HMWNT74UFEUBJKWJV2SIWBDKY62LQPLREQLE`
- **Verifier:** `CACIYXDY3GE5LRLNF3YF2BUCZLNSU2H3XE4PMZCEKVJLAZFKZ6LOP6GU`
- **Accepted proof (milestone-8):** tx `950797e5241f3e5be4d0e3d5d3abab9a27f02e4e19d763811b32c505aeff4b5d`, accepted in ledger `6498792`
- **Price data:** ledgers `6497651–6497662`, 10 trades, XLM priced in USDC, 14 decimals

The backend reads `fresh_price()` from this contract and the pool calls it on-chain. LedgerVM enforces price freshness inside `fresh_price()`. LedgerLend's pool relies on that call reverting, and its own `read_price()` also checks for positive prices and a TWAP/VWAP deviation of at most 10%; it does not enforce a maximum price age itself. `backend/data/proofs/` holds LedgerVM proof artifacts copied from the LedgerVM repository (Apache-2.0) for the proof explorer.

## 4. Redeploying the Pool (optional)

```bash
cd contracts
stellar contract build
stellar keys address eqora-admin        # admin address
stellar contract deploy \
  --wasm target/wasm32v1-none/release/lending_pool.wasm \
  --source-account eqora-admin \
  --network testnet
```

Then call `__constructor(admin, oracle, xlm_sac, usdc_sac)` with the LedgerVM price contract and the token SAC addresses, and update `contracts/deployments/testnet.json`.

## 5. Backend & Frontend Deployment

- **Backend:** Node.js ≥ 22. Run `npm start` in `backend/` (default port `8787`, override with `PORT`). Set `SOROBAN_RPC_URL` and the contract addresses if you redeploy. The backend stores nothing on disk: balances, positions and the activity feed are all read from Stellar. The demo runner checks the ports first and stops with a clear error when `PORT` or `WEB_PORT` is busy.
- **Frontend:** `cd frontend && npm run build` produces `dist/`. Set `VITE_API_URL` at build time to the backend's public URL. `frontend/vercel.json` contains SPA rewrites for static hosting.

### The hosted site

[ledgerlend.vercel.app](https://ledgerlend.vercel.app) runs the whole app as one Vercel project, set up by [`vercel.json`](../vercel.json):

- The frontend is served as static files from `frontend/dist`.
- The backend runs as one function, [`api/index.mjs`](../api/index.mjs), at `/api/*` on the same address. It uses the same request handler as `npm start`.
- Market data is cached at the edge for 10 to 30 seconds. Account data, quotes and transactions are never cached.

To publish a new version from the repository root:

```bash
npx vercel link --project ledgerlend   # first time only
npx vercel deploy --prod
```

No secrets or environment variables are needed.

## 6. Testnet Limits

- Testnet XLM/USDC have no real value.
- The UI's actions are **real testnet transactions**: the backend builds and simulates them, the demo key or your Freighter wallet signs, and they are submitted to Stellar Testnet. Hashes appear in Activity.
- Tokenized stocks are not deployed; they are planned.

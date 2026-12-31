import http from "node:http";
import { config } from "./config.js";
import { HttpError } from "./errors.js";
import {
  readLedgerVmPrice,
  readPoolPrice,
  readPoolReserves,
  readPoolAccount,
  readWalletBalances,
  fundWithFriendbot,
  depthNear,
  readOrderBook,
  readRecentTrades,
  readMarketStats24h,
  readCandles,
  quoteSwap,
  submitTx,
  DEMO_ACCOUNT,
  NETWORK,
} from "./stellar.js";
import {
  priceView,
  marketView,
  accountView,
  attachAccount,
  prepareAction,
  appendLog,
  history,
} from "./lending.js";
import { listProofs, getProof } from "./ledgerVm.js";
import { TransactionBuilder } from "@stellar/stellar-sdk";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
};

function json(res, status, body) {
  const data = JSON.stringify(body, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  res.writeHead(status, { ...headers, "Content-Type": "application/json" });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = "";
    req.on("data", (chunk) => {
      raw += chunk;
      if (raw.length > 64 * 1024) reject(new HttpError(413, "body too large"));
    });
    req.on("end", () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new HttpError(400, "invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function isAddress(v) {
  return typeof v === "string" && /^G[A-Z2-7]{55}$/.test(v);
}
function requireAddress(v, name = "user") {
  if (!isAddress(v)) throw new HttpError(400, `${name} must be a valid Stellar address (G...)`);
  return v;
}

// ── caches ──────────────────────────────────────────────────────────────────
let priceCache = { data: null, at: 0 };
let priceInflight = null;

async function getPrice(force = false) {
  const now = Date.now();
  if (!force && priceCache.data && now - priceCache.at < 20_000) return priceCache.data;
  if (priceInflight) return priceInflight;
  priceInflight = (async () => {
    try {
      const p = await readLedgerVmPrice();
      const out = {
        ...p,
        twap: BigInt(p.twap),
        vwap: BigInt(p.vwap),
        startMs: BigInt(p.startMs),
        endMs: BigInt(p.endMs),
        source: "ledgervm",
        fetchedAt: Date.now(),
      };
      priceCache = { data: out, at: Date.now() };
      return out;
    } catch (e) {
      if (priceCache.data) return { ...priceCache.data, source: "ledgervm-cache", staleError: e.message };
      throw new HttpError(503, `LedgerVM price unavailable: ${e.message}`);
    } finally {
      priceInflight = null;
    }
  })();
  return priceInflight;
}

let reservesCache = { data: null, at: 0 };
async function getReserves(force = false) {
  const now = Date.now();
  if (!force && reservesCache.data && now - reservesCache.at < 12_000) return reservesCache.data;
  try {
    const r = await readPoolReserves();
    reservesCache = { data: r, at: Date.now() };
    return r;
  } catch (e) {
    if (reservesCache.data) return reservesCache.data;
    throw new HttpError(503, `Could not read the pool contract on Stellar testnet: ${e.message}`);
  }
}

let poolPriceCache = { data: null, at: 0 };

async function getPoolPriceRead(force = false) {
  const now = Date.now();
  if (!force && poolPriceCache.at && now - poolPriceCache.at < 30_000) return poolPriceCache.data;
  try {
    const p = await readPoolPrice();
    poolPriceCache = { data: p, at: Date.now() };
    return p;
  } catch {
    return poolPriceCache.data;
  }
}

const candleCache = {};

async function handle(req, res, url) {
  const route = `${req.method} ${url.pathname}`;
  if (req.method === "OPTIONS") {
    res.writeHead(204, headers);
    res.end();
    return;
  }

  // ── meta ────────────────────────────────────────────────────────────────
  if (route === "GET /api/health") {
    let priceOk = false;
    try {
      await getPrice();
      priceOk = true;
    } catch { /* report */ }
    let reservesOk = false;
    try {
      await getReserves();
      reservesOk = true;
    } catch { /* report */ }
    return json(res, 200, {
      ok: true,
      network: config.network,
      priceOk,
      reservesOk,
      oracle: config.oracleAddress,
      pool: config.poolAddress,
      verifier: config.verifierAddress,
      ts: Date.now(),
    });
  }

  if (route === "GET /api/config") {
    return json(res, 200, {
      network: config.network,
      networkPassphrase: config.networkPassphrase,
      rpcUrl: config.rpcUrl,
      horizonUrl: config.horizonUrl,
      demoAccount: DEMO_ACCOUNT,
      contracts: config.deployment?.contracts ?? {
        LendingPool: config.poolAddress,
        LedgerVmPriceConsumer: config.oracleAddress,
        LedgerVmVerifier: config.verifierAddress,
        XLM_SAC: config.xlmSac,
        USDC_SAC: config.usdcSac,
      },
      assets: {
        XLM: {
          symbol: "XLM",
          name: "Stellar (testnet XLM)",
          decimals: 7,
          native: true,
          issuer: null,
          sac: config.xlmSac,
        },
        USDC: {
          symbol: "USDC",
          name: "USD Coin (Circle testnet)",
          decimals: 7,
          native: false,
          issuer: config.usdcIssuer,
          sac: config.usdcSac,
        },
      },
      oracle: {
        name: "LedgerVM",
        repo: "https://github.com/aagneye/ledgerVM",
        model: "RISC Zero zkVM Groth16 proof of Stellar SDEX TWAP/VWAP",
        priceContract: config.oracleAddress,
        verifierContract: config.verifierAddress,
        decimals: 14,
      },
      roadmap: {
        tokenizedStocks: {
          status: "planned",
          note: "Tokenized stocks need supported Stellar stock tokens and a trusted stock-price source that can prove their price. XLM/USDC is the first validated market: XLM is priced by LedgerVM's proof-verified TWAP and USDC at a protected $1 peg. EURC, AQUA, USDY, CETES and USTRY stay planned until LedgerVM or another trusted oracle can verify their price — no price is served for them today.",
        },
      },
    });
  }

  if (route === "GET /api/price") {
    try {
      const price = await getPrice(url.searchParams.get("refresh") === "1");
      return json(res, 200, priceView(price));
    } catch (e) {
      return json(res, e.status || 500, { error: e.message });
    }
  }

  if (route === "GET /api/markets") {
    try {
      const price = await getPrice();
      const reserves = await getReserves();
      const view = marketView(price, reserves);
      const user = url.searchParams.get("user");
      let body = view;
      if (user) {
        requireAddress(user);
        const [poolAcct, wallet] = await Promise.all([readPoolAccount(user), readWalletBalances(user)]);
        body = attachAccount(view, user, poolAcct, wallet, price);
      }
      return json(res, 200, body);
    } catch (e) {
      return json(res, e.status || 500, { error: e.message });
    }
  }

  if (route === "GET /api/account") {
    try {
      const user = requireAddress(url.searchParams.get("user"));
      const [price, reserves] = await Promise.all([getPrice(), getReserves()]);
      const view = marketView(price, reserves);
      const [poolAcct, wallet] = await Promise.all([readPoolAccount(user), readWalletBalances(user)]);
      const acct = accountView(price, poolAcct, wallet);
      acct.address = user;
      acct.isDemo = user === DEMO_ACCOUNT;
      return json(res, 200, { account: acct, walletOnChain: wallet, price: view.price });
    } catch (e) {
      return json(res, e.status || 500, { error: e.message });
    }
  }

  if (route === "GET /api/history") {
    try {
      const user = url.searchParams.get("user");
      if (user) requireAddress(user);
      const limit = Math.min(Number(url.searchParams.get("limit") || 100), 500);
      return json(res, 200, { transactions: history(user, limit) });
    } catch (e) {
      return json(res, e.status || 500, { error: e.message });
    }
  }

  // ── trade (Stellar DEX) ─────────────────────────────────────────────────
  if (route === "GET /api/trade/market") {
    try {
      const [price, book, trades, stats24h] = await Promise.all([
        getPrice(),
        readOrderBook(200),
        readRecentTrades(20),
        readMarketStats24h(),
      ]);
      const bestBid = book.bids[0]?.price ?? null;
      const bestAsk = book.asks[0]?.price ?? null;
      return json(res, 200, {
        pair: "XLM/USDC",
        base: "XLM",
        quote: "USDC",
        venue: "Stellar DEX (testnet order book)",
        price: priceView(price),
        stats24h,
        book: {
          bids: book.bids.slice(0, 8),
          asks: book.asks.slice(0, 8),
          bestBid,
          bestAsk,
          spread: bestBid != null && bestAsk != null ? bestAsk - bestBid : null,
          near: depthNear(book, stats24h.last, 5),
        },
        recentTrades: trades,
        ts: Date.now(),
      });
    } catch (e) {
      return json(res, e.status || 500, { error: e.message });
    }
  }

  if (route === "GET /api/trade/candles") {
    try {
      const sec = Number(url.searchParams.get("interval") || 300);
      const limit = Math.min(Math.max(Number(url.searchParams.get("limit") || 160), 20), 400);
      const key = `${sec}:${limit}`;
      const now = Date.now();
      // fresh=1 skips the read cache — the trade ticket sends it right after a
      // successful swap so the new print shows up immediately instead of up to
      // 30s later.
      const fresh = url.searchParams.get("fresh") === "1";
      if (!fresh && candleCache[key] && now - candleCache[key].at < 30_000) {
        return json(res, 200, candleCache[key].data);
      }
      const data = await readCandles(sec, limit);
      candleCache[key] = { data, at: now };
      return json(res, 200, data);
    } catch (e) {
      return json(res, e.status || 500, { error: e.message });
    }
  }

  if (route === "GET /api/trade/quote") {
    try {
      const side = url.searchParams.get("side") || "sell";
      const amount = url.searchParams.get("amount");
      const q = await quoteSwap(side, amount);
      return json(res, 200, q);
    } catch (e) {
      return json(res, e.status || 500, { error: e.message });
    }
  }

  // ── proofs ──────────────────────────────────────────────────────────────
  if (route === "GET /api/proofs") {
    try {
      const proofs = listProofs();
      let live = null;
      try {
        live = await getPrice();
      } catch { /* offline */ }
      const poolRead = await getPoolPriceRead();
      return json(res, 200, {
        proofs,
        livePrice: live ? priceView(live) : null,
        contractRead: poolRead,
        oracle: config.oracleAddress,
        verifier: config.verifierAddress,
        pool: config.poolAddress,
      });
    } catch (e) {
      return json(res, e.status || 500, { error: e.message });
    }
  }

  const proofMatch = url.pathname.match(/^\/api\/proofs\/([a-z0-9-]+)$/);
  if (req.method === "GET" && proofMatch) {
    const proof = getProof(proofMatch[1]);
    if (!proof) return json(res, 404, { error: "proof not found" });
    return json(res, 200, { proof });
  }

  // ── real on-chain actions ───────────────────────────────────────────────
  if (req.method === "POST" && route === "POST /api/prepare") {
    try {
      const body = await readBody(req);
      const out = await prepareAction(body);
      return json(res, 200, out);
    } catch (e) {
      return json(res, e.status || 500, { error: e.message });
    }
  }

  if (req.method === "POST" && route === "POST /api/submit") {
    try {
      const body = await readBody(req);
      if (typeof body.xdr !== "string" || body.xdr.length < 20) {
        throw new HttpError(400, "xdr is required (signed transaction envelope)");
      }
      let tx;
      try {
        tx = TransactionBuilder.fromXDR(body.xdr, NETWORK);
      } catch {
        throw new HttpError(400, "Could not decode the signed transaction");
      }
      const r = await submitTx(tx);
      const meta = body.log && typeof body.log === "object" ? body.log : {};
      const user = tx.source;
      const log = appendLog({
        user,
        mode: typeof body.mode === "string" && body.mode ? body.mode.slice(0, 16) : "wallet",
        type: String(meta.type || "contract").slice(0, 24),
        asset: meta.asset ? String(meta.asset).slice(0, 12) : null,
        amount: meta.amount != null ? String(meta.amount).slice(0, 24) : null,
        detail: String(meta.detail || "Stellar testnet transaction").slice(0, 200),
        hash: r.hash,
        status: r.status,
      });
      return json(res, 200, { ...r, log });
    } catch (e) {
      return json(res, e.status || 500, { error: e.message });
    }
  }

  if (req.method === "POST" && (route === "POST /api/fund" || route === "POST /api/faucet")) {
    try {
      const body = await readBody(req);
      const user = requireAddress(body.user);
      const r = await fundWithFriendbot(user);
      if (r.ok) {
        appendLog({
          user,
          mode: body.mode || null,
          type: "faucet",
          asset: "XLM",
          amount: "10000",
          detail: "Funded with real testnet XLM (Friendbot)",
          hash: r.hash || null,
          status: "SUCCESS",
        });
      }
      return json(res, 200, r);
    } catch (e) {
      return json(res, e.status || 500, { error: e.message });
    }
  }

  return json(res, 404, { error: "not found" });
}

export function startServer() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    handle(req, res, url).catch((error) => {
      if (!res.headersSent) json(res, 500, { error: error.message || String(error) });
      else res.end();
    });
  });
  server.listen(config.port, () => {
    console.log(`[api] http://localhost:${config.port}`);
  });
  return server;
}

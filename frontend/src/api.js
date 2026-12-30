import { API } from "./config.js";

async function json(path, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 30_000);
  try {
    const res = await fetch(`${API}${path}`, { ...options, signal: controller.signal });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
    return body;
  } catch (e) {
    if (e.name === "AbortError") throw new Error("request timed out — backend unreachable");
    throw e;
  } finally {
    clearTimeout(timeout);
  }
}

function post(path, body) {
  return json(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// Config & health
export const getConfig = () => json("/api/config");
export const getHealth = () => json("/api/health");

// Markets / account / history
export const getMarkets = (user) => json(`/api/markets${user ? `?user=${encodeURIComponent(user)}` : ""}`);
export const getAccount = (user) => json(`/api/account?user=${encodeURIComponent(user)}`);
export const getHistory = (user) => json(`/api/history?user=${encodeURIComponent(user)}`);

// Trade / quote
export const getQuote = (side, amount) => json(`/api/trade/quote?side=${side}&amount=${amount}`);
export const getOrderBook = () => json(`/api/trade/market`);
export const getCandles = (interval = 300, limit = 160, fresh = false) =>
  json(`/api/trade/candles?interval=${interval}&limit=${limit}${fresh ? "&fresh=1" : ""}`);

// Actions (real on-chain via backend prepare/submit)
export const prepareAction = (body) => post("/api/prepare", body);
export const submitTx = (xdr) => post("/api/submit", { xdr });

// Fund with testnet XLM (Friendbot)
export const fund = (user) => post("/api/fund", { user });

// Proofs
export const getProofs = () => json("/api/proofs");
export const getProof = (id) => json(`/api/proofs/${encodeURIComponent(id)}`);
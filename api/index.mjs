// Vercel entry point: runs the backend as a function next to the static site,
// so the page and its API share one address.
import { handleRequest } from "../backend/src/server.js";
import { pendingBackgroundWork } from "../backend/src/stellar.js";

// How long Vercel's edge may reuse an answer: [fresh seconds, seconds it may
// serve the old answer while fetching a new one]. Account data, quotes and
// transactions are never cached.
const EDGE_CACHE = {
  "/api/config": [300, 86_400],
  "/api/proofs": [30, 600],
  "/api/trade/market": [10, 60],
  "/api/trade/candles": [30, 300],
};

const waitUntil = (promise) => globalThis[Symbol.for("@vercel/request-context")]?.get?.()?.waitUntil?.(promise);

export default async function handler(req, res) {
  const url = new URL(req.url, "http://localhost");
  const cache = EDGE_CACHE[url.pathname];
  if (req.method === "GET" && cache && !url.searchParams.has("fresh")) {
    const writeHead = res.writeHead.bind(res);
    res.writeHead = (status, headers) =>
      writeHead(status, status === 200 ? { ...headers, "CDN-Cache-Control": `s-maxage=${cache[0]}, stale-while-revalidate=${cache[1]}` } : headers);
  }
  await handleRequest(req, res);
  // Let the trade history finish loading after the answer has been sent.
  const work = pendingBackgroundWork();
  if (work) waitUntil(work);
}

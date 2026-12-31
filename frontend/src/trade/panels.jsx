import { useEffect, useState } from "react";
import AssetIcon from "../AssetIcon.jsx";
import Icon from "../icons.jsx";
import { fmtPct, fmtToken, fmtUsd, shortHash, timeAgo } from "../format.js";
import { ASSETS, EXPLORER } from "../config.js";
import { MARKET_GROUPS, PLANNED_MARKETS } from "../markets.js";

const signedPct = (v) => (v == null ? "—" : `${v >= 0 ? "+" : ""}${fmtPct(v, 2)}`);
const toneOf = (v) => (v == null ? "" : v >= 0 ? "up" : "down");

export function DrawerHead({ title, onClose, children }) {
  return (
    <div className="drawer-head">
      <h2>{title}</h2>
      {children}
      <button className="icon-btn" aria-label="Close panel" title="Close panel" onClick={onClose}><Icon name="close" /></button>
    </div>
  );
}

export function StatList({ rows }) {
  return (
    <dl className="stat-list">
      {rows.map(([k, v, tone]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd className={tone || ""}>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/* ── watchlist: every market, then details of the live pair ─────────────── */
export function Watchlist({ price, change, onOpenTicket, onClose }) {
  return (
    <>
      <DrawerHead title="Watchlist" onClose={onClose} />
      <div className="drawer-body flush">
        <div className="watch-row head"><span>Symbol</span><span>Last</span><span>24h</span></div>
        {MARKET_GROUPS.map((g) => (
          <section key={g.key}>
            <h3 className="watch-group">{g.label}</h3>
            {g.symbols.map((sym) => {
              const live = Boolean(ASSETS[sym]);
              const name = ASSETS[sym]?.name ?? PLANNED_MARKETS.find((m) => m.sym === sym)?.name ?? sym;
              const isXlm = sym === "XLM";
              return (
                <button key={sym} className="watch-row" disabled={!live} title={live ? `${name} — open the order ticket` : `${name} — planned, no price yet`} onClick={onOpenTicket}>
                  <span className="watch-sym"><AssetIcon sym={sym} size={20} /><b>{sym}</b></span>
                  <span>{isXlm ? fmtUsd(price, 4) : live ? "$1.0000" : "—"}</span>
                  {live
                    ? <span className={isXlm ? toneOf(change) : "muted"}>{isXlm ? signedPct(change) : "peg"}</span>
                    : <span className="mr-tag planned">Planned</span>}
                </button>
              );
            })}
          </section>
        ))}
        <p className="tt-hint pad">
          XLM/USDC is the only pair live on the Stellar DEX today — real order book and real candles, with XLM priced
          by LedgerVM&apos;s proof-verified TWAP and USDC held at a protected $1 peg. The others are planned: they get
          listed once a trusted oracle can verify their price, and until then they have no contract, no liquidity and
          no price.
        </p>
      </div>
    </>
  );
}

/* ── LedgerVM oracle, kept clearly apart from the DEX market price ──────── */
export function OraclePanel({ price, dexPrice, onClose }) {
  const twap = Number(price?.price || 0);
  const diff = twap > 0 && dexPrice > 0 ? ((dexPrice - twap) / twap) * 100 : null;
  const verified = Boolean(price?.journalDigest);
  return (
    <>
      <DrawerHead title="LedgerVM oracle" onClose={onClose}>
        <span className={`mr-tag ${verified ? "ok" : ""}`}>{verified ? "✓ proof-backed" : "unverified"}</span>
      </DrawerHead>
      <div className="drawer-body">
        <div className="big-quote">{fmtUsd(twap, 4)}<span>verified TWAP</span></div>
        <StatList
          rows={[
            ["VWAP", fmtUsd(Number(price?.vwap || 0), 4)],
            ["DEX market price", fmtUsd(dexPrice, 4)],
            ["DEX vs oracle", signedPct(diff), toneOf(diff)],
            ["Price window ended", price?.endMs ? timeAgo(price.endMs) : "—"],
            ["Ledger range", `${price?.startLedger ?? "—"}–${price?.endLedger ?? "—"}`],
            ["Proof trades", price?.tradeCount ?? 0],
          ]}
        />
        <p className="tt-hint">
          DEX market price is the latest Stellar DEX print. LedgerVM TWAP is the proof-verified price over the ledger
          window above. They are different measurements — do not treat a DEX print as the verified price.
        </p>
      </div>
    </>
  );
}

/* ── bottom panel ───────────────────────────────────────────────────────── */
export function MarketStats({ book, stats, price }) {
  const { bestBid, bestAsk } = book || {};
  const spread = bestBid != null && bestAsk != null ? bestAsk - bestBid : null;
  // Spread % is measured against the mid price, the standard convention.
  const spreadPct = spread != null && bestAsk + bestBid > 0 ? (spread / ((bestAsk + bestBid) / 2)) * 100 : null;
  const depth = (side) => fmtToken((book?.[side] || []).reduce((s, l) => s + Number(l.amount || 0), 0), 0);
  const cells = [
    ["Best bid", fmtUsd(bestBid, 4), "", "up"],
    ["Best ask", fmtUsd(bestAsk, 4), "", "down"],
    ["Spread", fmtUsd(spread, 4), spreadPct == null ? "" : `${fmtPct(spreadPct, 2)} of mid${spreadPct >= 2 ? " · low liquidity" : ""}`],
    ["24h change", signedPct(stats?.changePct), "", toneOf(stats?.changePct)],
    ["24h volume (DEX)", `${fmtToken(stats?.volumeBase ?? price?.baseVolume, 0)} XLM`, `${fmtUsd(stats?.volumeQuote ?? price?.quoteVolume)} USDC · ${stats?.trades ?? 0} trades`],
    ["24h high / low", `${fmtUsd(stats?.high, 4)} / ${fmtUsd(stats?.low, 4)}`, "raw prints, unfiltered"],
    ["Book depth", `${depth("bids")} / ${depth("asks")}`, "XLM bid / ask"],
  ];
  return (
    <div className="stat-grid">
      {cells.map(([k, v, sub, tone]) => (
        <div key={k}>
          <span className="k">{k}</span>
          <span className={`v ${tone || ""}`}>{v}</span>
          {sub && <span className="sub">{sub}</span>}
        </div>
      ))}
    </div>
  );
}

export function TradeHistory({ connected, trades }) {
  if (!connected) return <div className="empty">Connect a wallet to see your trade history.</div>;
  if (!trades.length) return <div className="empty">No trades yet through LedgerLend — use the order ticket to get started.</div>;
  return (
    <table className="ws-table">
      <thead><tr><th>Trade</th><th>Amount</th><th>Status</th><th>Signed with</th><th>Time</th><th>Transaction</th></tr></thead>
      <tbody>
        {trades.slice(0, 20).map((t) => (
          <tr key={t.id}>
            <td>{t.detail}</td>
            <td>{fmtToken(t.amount, 4)} {t.asset || ""}</td>
            <td>{t.status}</td>
            <td>{t.mode === "demo" ? "demo key" : "wallet"}</td>
            <td>{timeAgo(t.ts)}</td>
            <td>{t.hash ? <a className="mono" href={`${EXPLORER}/tx/${t.hash}`} target="_blank" rel="noreferrer">{shortHash(t.hash)}</a> : "—"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function DataQuality({ quality: q, candleCount, label }) {
  if (!q) return <div className="empty">Data quality details load with the candles.</div>;
  const rows = [
    ["Window trades", q.windowTrades, "All real Stellar DEX fills inside the requested interval window."],
    ["Used trades", q.usedTrades, "Fills that survived the level and spike filters and form the candles."],
    ["Odd prints filtered", q.oddPrintsFiltered, `Prints more than ${q.levelTolerancePct}% away from the running ${q.levelWindow}-trade median (re-checked every ${q.levelRerun} trades). Protects against stray fills far from the market.`],
    ["Level filter", q.levelFiltered, "Removed by the median-distance (level) filter."],
    ["Spike filter", q.spikeFiltered, `Removed by the ${q.spikeTolerancePct}% single-print spike filter.`],
    ["Extreme wick prints", q.extremeWickPrints, `Prints outside the ${q.wickTolerancePct}% wick tolerance; they stay in the body and volume but are excluded from high/low.`],
    ["Wick-clipped candles", q.wickClippedCandles, "Candles whose displayed wick was clipped to nearby prints. Real high/low are still reported in the legend."],
    ["Candles", candleCount, `${label} bars over real DEX trades.`],
  ];
  return (
    <table className="ws-table">
      <tbody>{rows.map(([k, v, d]) => <tr key={k}><td>{k}</td><td><b>{v}</b></td><td className="wrap muted">{d}</td></tr>)}</tbody>
    </table>
  );
}

export function UtcClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return <span className="ws-clock" title="Chart times are in UTC">{now.toISOString().slice(11, 19)} (UTC)</span>;
}

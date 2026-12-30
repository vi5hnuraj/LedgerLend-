import { useMemo, useState } from "react";
import { fmtNum, fmtToken, fmtUsd } from "./format.js";

// Exchange-style market panel: an order book (asks above the mid price, bids
// below it, depth bars behind every level) and a tape of real fills, switched
// with tabs — the layout used by the reference exchange UI.
//
// Everything shown here is live Stellar DEX data on testnet:
//   · book   → Horizon GET /order_book (resting orders)
//   · trades → Horizon /trades for XLM/USDC (actual fills)

const clock = (ms) => {
  if (!ms) return "—";
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

function BookRow({ row, side, maxCum }) {
  const pct = maxCum > 0 ? Math.min(100, (row.cum / maxCum) * 100) : 0;
  return (
    <div className={`mp-row ${side}`}>
      <div className="bar" style={{ width: `${pct}%` }} />
      <span className="px">{fmtToken(row.p, 4)}</span>
      <span>{fmtToken(row.a, 2)}</span>
      <span>{fmtNum(row.cum, 2)}</span>
    </div>
  );
}

export default function MarketPanel({ book, trades = [], refPrice = 0, error = null, rows = 9, tapeRows = 20 }) {
  const [tab, setTab] = useState("book");

  const sides = useMemo(() => {
    const bids = (book?.bids || []).slice(0, rows);
    // Horizon returns the best ask first; reverse it so the best ask sits
    // directly above the mid row, closest to the best bid below it.
    const asks = (book?.asks || []).slice(0, rows).slice().reverse();
    let cum = 0;
    const bidRows = bids.map((b) => {
      cum += Number(b.amount) || 0;
      return { p: Number(b.price), a: Number(b.amount) || 0, cum };
    });
    cum = 0;
    const askRows = asks.map((a) => {
      cum += Number(a.amount) || 0;
      return { p: Number(a.price), a: Number(a.amount) || 0, cum };
    });
    // Each side is scaled to its own deepest level: a single whale order on
    // one side would otherwise flatten the other side's bars to nothing. The
    // TOTAL column still carries the true cumulative size.
    const maxBid = bidRows[bidRows.length - 1]?.cum || 0;
    const maxAsk = askRows[askRows.length - 1]?.cum || 0;
    return { bidRows, askRows, maxBid, maxAsk };
  }, [book, rows]);

  // Tape colours follow the tick: a fill above the previous one is an up-tick,
  // below it a down-tick (Horizon does not expose the aggressor side).
  const tape = useMemo(() => {
    const list = trades.slice(0, tapeRows);
    return list.map((t, i) => {
      const older = list[i + 1];
      const up = older ? Number(t.price) >= Number(older.price) : Number(t.price) >= Number(refPrice || 0);
      return { ...t, up };
    });
  }, [trades, tapeRows, refPrice]);

  const bestBid = book?.bestBid ?? sides.bidRows[0]?.p ?? null;
  const bestAsk = book?.bestAsk ?? sides.askRows[sides.askRows.length - 1]?.p ?? null;
  const spread = book?.spread ?? (bestBid != null && bestAsk != null ? bestAsk - bestBid : null);
  const last = refPrice || null;

  return (
    <div className="mp-card">
      <div className="mp-tabs">
        <button className={`mp-tab ${tab === "book" ? "active" : ""}`} onClick={() => setTab("book")}>
          Order book
        </button>
        <button className={`mp-tab ${tab === "trades" ? "active" : ""}`} onClick={() => setTab("trades")}>
          Trades
        </button>
        <span className="mp-live">
          <i className="dot" /> real · Stellar DEX
        </span>
      </div>

      {tab === "book" ? (
        <div className="mp-body">
          <div className="mp-head">
            <span>Price (USDC)</span>
            <span>Size (XLM)</span>
            <span>Total</span>
          </div>

          {sides.askRows.map((r, i) => (
            <BookRow key={`a${i}`} row={r} side="ask" maxCum={sides.maxAsk} />
          ))}

          <div className="mp-mid">
            <b className={last != null && bestBid != null && last >= bestBid ? "up" : "down"}>
              {last != null ? fmtUsd(last, 4) : "—"}
            </b>
            <span className={`spread ${spread != null && bestAsk && (spread / bestAsk) * 100 >= 2 ? "wide" : ""}`}>
              Spread {spread != null ? fmtUsd(spread, 4) : "—"}
              {spread != null && bestAsk ? ` · ${((spread / bestAsk) * 100).toFixed(2)}% of best ask` : ""}
              {spread != null && bestAsk && (spread / bestAsk) * 100 >= 2 && <em className="wide-flag"> · wide</em>}
            </span>
          </div>

          {sides.bidRows.map((r, i) => (
            <BookRow key={`b${i}`} row={r} side="bid" maxCum={sides.maxBid} />
          ))}

          {!book && (
            <div className="mp-empty">{error ? `Order book unavailable — ${error}` : "Loading order book…"}</div>
          )}
          {book && !sides.bidRows.length && !sides.askRows.length && (
            <div className="mp-empty">No resting orders on this market right now.</div>
          )}
        </div>
      ) : (
        <div className="mp-body">
          <div className="mp-head">
            <span>Time</span>
            <span>Price (USDC)</span>
            <span>Size (XLM)</span>
          </div>

          {tape.map((t, i) => (
            <div className={`mp-row tape ${t.up ? "bid" : "ask"}`} key={t.hash || i} title={t.hash || ""}>
              <span className="tm">{clock(t.ts)}</span>
              <span className="px">{fmtUsd(t.price, 4)}</span>
              <span>{fmtToken(t.baseAmount, 2)}</span>
            </div>
          ))}

          {!tape.length && (
            <div className="mp-empty">{error ? "Trade tape unavailable" : "Loading trades…"}</div>
          )}
        </div>
      )}
    </div>
  );
}

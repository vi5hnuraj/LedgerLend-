import { useCallback, useEffect, useRef, useState } from "react";
import { getCandles, getHistory, getOrderBook } from "./api.js";
import { fmtUsd } from "./format.js";
import Icon from "./icons.jsx";
import MarketPanel from "./MarketPanel.jsx";
import CandleChart from "./trade/CandleChart.jsx";
import { ChartToolbar, DrawingTools } from "./trade/ChartToolbar.jsx";
import { INTERVALS } from "./trade/intervals.js";
import OrderTicket from "./trade/OrderTicket.jsx";
import { DataQuality, DrawerHead, MarketStats, OraclePanel, TradeHistory, UtcClock, Watchlist } from "./trade/panels.jsx";

const DRAWERS = [
  { key: "ticket", icon: "ticket", label: "Order ticket" },
  { key: "watchlist", icon: "list", label: "Watchlist" },
  { key: "book", icon: "book", label: "Order book and trades" },
  { key: "oracle", icon: "shield", label: "LedgerVM oracle" },
];
const BOTTOM_TABS = [
  { key: "stats", label: "Market stats" },
  { key: "history", label: "Trade history" },
  { key: "quality", label: "Data quality" },
];
const SCALE_MODES = [
  { mode: 2, label: "%", title: "Percentage scale" },
  { mode: 1, label: "log", title: "Logarithmic scale" },
  { mode: 0, label: "auto", title: "Regular scale" },
];

const NO_DRAWINGS = []; // stable reference while drawings are hidden
const toggled = (list, key) => (list.includes(key) ? list.filter((k) => k !== key) : [...list, key]);

/* ── trade workspace: chart in the middle, tools and panels docked around ── */
export default function Trade({ wallet, markets, account, onToast, refresh, onSearch }) {
  const wsRef = useRef(null);
  const chartRef = useRef(null);
  const ticketRef = useRef(null);

  /* chart state */
  const [view, setView] = useState({ interval: "15m", whole: false }); // whole = full history in view
  const [chartType, setChartType] = useState("candles");
  const [studies, setStudies] = useState([]);
  const [volume, setVolume] = useState(true);
  const [scaleMode, setScaleMode] = useState(0);
  const [tool, setTool] = useState("cross");
  const [magnet, setMagnet] = useState(false);
  const [drawings, setDrawings] = useState([]);
  const [hideDrawings, setHideDrawings] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);

  /* panels */
  const [drawer, setDrawer] = useState("ticket");
  const [bottomTab, setBottomTab] = useState("stats");
  const [bottomOpen, setBottomOpen] = useState(true);

  /* order inputs shared by the chart and the ticket */
  const [side, setSide] = useState("buy"); // buy = spend USDC for XLM, sell = spend XLM for USDC
  // Price picked by clicking the chart — a reference for the ticket only.
  const [chartPrice, setChartPrice] = useState(null);

  /* data */
  const [candles, setCandles] = useState(null); // { key, list, quality } of the last loaded interval
  const [candleErr, setCandleErr] = useState(null);
  const [market, setMarket] = useState(null);
  const [marketErr, setMarketErr] = useState(null);
  const [history, setHistory] = useState([]);

  const price = markets?.price;
  const xlmPrice = Number(price?.price || 0);
  const book = market?.book;
  const { key: intervalKey, sec, limit, label } = INTERVALS.find((i) => i.key === view.interval);

  /* ── data loading ─────────────────────────────────────────────────── */
  const loadMarket = useCallback(async () => {
    try {
      setMarket(await getOrderBook());
      setMarketErr(null);
    } catch (e) {
      setMarketErr(e.message);
    }
  }, []);

  const wantedRef = useRef(intervalKey);
  wantedRef.current = intervalKey;
  const loadCandles = useCallback(async (fresh = false) => {
    try {
      const data = await getCandles(sec, limit, fresh);
      if (wantedRef.current !== intervalKey) return; // a newer interval was picked meanwhile
      setCandles({ key: intervalKey, list: data.candles || [], quality: data.dataQuality || null });
      setCandleErr(null);
    } catch (e) {
      if (wantedRef.current === intervalKey) setCandleErr(e.message);
    }
  }, [sec, limit, intervalKey]);

  const loadHistory = useCallback(async () => {
    if (!wallet.account) { setHistory([]); return; }
    try {
      const data = await getHistory(wallet.account);
      setHistory((data.transactions || []).filter((t) => t.type === "trade"));
    } catch { /* keep stale */ }
  }, [wallet.account]);

  useEffect(() => {
    loadMarket();
    const id = setInterval(loadMarket, 15_000);
    return () => clearInterval(id);
  }, [loadMarket]);

  useEffect(() => {
    setCandleErr(null);
    loadCandles();
    const id = setInterval(loadCandles, 60_000);
    return () => clearInterval(id);
  }, [loadCandles]);

  useEffect(() => { loadHistory(); }, [loadHistory]);

  const onTraded = () => {
    refresh();
    loadMarket();
    loadHistory();
    loadCandles(true); // pull the just-executed print into the chart now
  };

  /* ── chart actions ────────────────────────────────────────────────── */
  // Click on the chart → mark that price in the ticket (reference only;
  // orders still execute at the best available DEX price).
  const pickChartPrice = (p) => {
    setChartPrice(p);
    if (drawer !== "ticket") {
      onToast?.({ kind: "ok", msg: `Chart price ${fmtUsd(p, 4)} marked in the ticket — LedgerLend trades as a market order at the best DEX price (no limit orders).` });
    }
  };

  const toggleStudy = (key) => (key === "volume" ? setVolume((v) => !v) : setStudies((s) => toggled(s, key)));

  const saveSnapshot = () => {
    chartRef.current?.snapshot()?.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `XLMUSDC_${label}_${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.png`;
      a.click();
      URL.revokeObjectURL(a.href);
    });
  };

  useEffect(() => {
    const onChange = () => setFullscreen(document.fullscreenElement === wsRef.current);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const toggleFullscreen = () => (fullscreen ? document.exitFullscreen() : wsRef.current?.requestFullscreen?.());

  const openTicket = (nextSide) => {
    if (nextSide) setSide(nextSide);
    setDrawer("ticket");
    // On narrow screens the ticket sits below the chart.
    requestAnimationFrame(() => ticketRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
  };

  /* ── render ───────────────────────────────────────────────────────── */
  const list = candles?.list || [];
  const displayPrice = list.length ? list[list.length - 1].close : xlmPrice;
  const closeDrawer = () => setDrawer(null);
  const loadedLabel = INTERVALS.find((i) => i.key === candles?.key)?.label;

  return (
    <div className={`ws ${drawer ? "" : "no-drawer"}`} ref={wsRef}>
      <ChartToolbar
        interval={intervalKey} onInterval={(interval) => setView({ interval, whole: false })}
        type={chartType} onType={setChartType}
        studies={studies} volume={volume} onStudy={toggleStudy}
        live={!marketErr} onSearch={onSearch}
        onSnapshot={saveSnapshot} fullscreen={fullscreen} onFullscreen={toggleFullscreen}
      />

      <DrawingTools
        tool={tool} onTool={setTool}
        magnet={magnet} onMagnet={() => setMagnet((m) => !m)}
        onZoom={(f) => chartRef.current?.zoom(f)} onReset={() => chartRef.current?.reset()}
        drawingCount={drawings.length} hidden={hideDrawings}
        onHide={() => setHideDrawings((h) => !h)}
        onClear={() => { setDrawings([]); setHideDrawings(false); }}
      />

      <section className="ws-chart" aria-label="XLM/USDC chart">
        {list.length ? (
          <CandleChart
            ref={chartRef}
            candles={list} dataKey={candles.key} fit={view.whole}
            sec={INTERVALS.find((i) => i.key === candles.key).sec} label={loadedLabel}
            type={chartType} studies={studies} volume={volume} scaleMode={scaleMode}
            tool={tool} onToolDone={() => setTool("cross")} magnet={magnet}
            drawings={hideDrawings ? NO_DRAWINGS : drawings}
            onDraw={(d) => { setDrawings((all) => [...all, d]); setHideDrawings(false); }}
            onPickPrice={pickChartPrice}
          >
            <div className="quote-tiles">
              <button className="sell" onClick={() => openTicket("sell")} title="Sell XLM at the best bid">
                <b>{book?.bestBid != null ? book.bestBid.toFixed(4) : "—"}</b><span>SELL</span>
              </button>
              <em title="Spread">{book?.spread != null ? book.spread.toFixed(4) : "—"}</em>
              <button className="buy" onClick={() => openTicket("buy")} title="Buy XLM at the best ask">
                <b>{book?.bestAsk != null ? book.bestAsk.toFixed(4) : "—"}</b><span>BUY</span>
              </button>
            </div>
          </CandleChart>
        ) : (
          <div className="ws-empty">
            {candleErr ? `Candle history unavailable — ${candleErr}` : candles ? "No trades in this window." : "Loading XLM/USDC history…"}
          </div>
        )}
        {candles && candles.key !== intervalKey && (
          <div className="ws-loading" role="status">{candleErr ? `Could not load ${label} — ${candleErr}` : `Loading ${label}…`}</div>
        )}
        <div className="ws-range">
          {INTERVALS.map((i) => (
            <button
              key={i.key}
              className={`tool-btn ${view.whole && intervalKey === i.key ? "on" : ""}`}
              title={`${i.range} in ${i.label} bars`}
              onClick={() => setView({ interval: i.key, whole: true })}
            >
              {i.range}
            </button>
          ))}
          <UtcClock />
          {SCALE_MODES.map((m) => (
            <button key={m.mode} className={`tool-btn ${scaleMode === m.mode ? "on" : ""}`} title={m.title} aria-pressed={scaleMode === m.mode} onClick={() => setScaleMode(m.mode)}>
              {m.label}
            </button>
          ))}
        </div>
      </section>

      <section className="ws-bottom" aria-label="Market details">
        <div className="line-tabs">
          {BOTTOM_TABS.map((t) => (
            <button
              key={t.key}
              className={bottomOpen && bottomTab === t.key ? "active" : ""}
              onClick={() => {
                setBottomOpen(!(bottomOpen && bottomTab === t.key));
                setBottomTab(t.key);
                if (t.key === "history") loadHistory();
              }}
            >
              {t.label}
            </button>
          ))}
          <button className="icon-btn" aria-label={bottomOpen ? "Collapse panel" : "Expand panel"} title={bottomOpen ? "Collapse panel" : "Expand panel"} onClick={() => setBottomOpen((o) => !o)}>
            <Icon name="chevron" size={16} className={bottomOpen ? "" : "flip"} />
          </button>
        </div>
        {bottomOpen && (
          <div className="ws-bottom-body">
            {bottomTab === "stats" && <MarketStats book={book} stats={market?.stats24h} price={displayPrice} />}
            {bottomTab === "history" && <TradeHistory connected={Boolean(wallet.account)} trades={history} />}
            {bottomTab === "quality" && <DataQuality quality={candles?.quality} candleCount={list.length} label={loadedLabel} />}
          </div>
        )}
      </section>

      <aside className="ws-drawer" hidden={!drawer}>
        {/* The ticket stays mounted so a typed order survives switching panels. */}
        <div className="drawer" hidden={drawer !== "ticket"} ref={ticketRef}>
          <OrderTicket
            wallet={wallet} account={account} markets={markets}
            xlmPrice={xlmPrice} displayPrice={displayPrice} book={book}
            side={side} onSide={setSide}
            chartPrice={chartPrice} onClearChartPrice={() => setChartPrice(null)}
            onToast={onToast} onTraded={onTraded} onClose={closeDrawer}
          />
        </div>
        {drawer && drawer !== "ticket" && (
          <div className="drawer">
            {drawer === "watchlist" && (
              <Watchlist price={displayPrice} change={market?.stats24h?.changePct ?? null} onOpenTicket={() => openTicket()} onClose={closeDrawer} />
            )}
            {drawer === "book" && (
              <>
                <DrawerHead title="Order book" onClose={closeDrawer} />
                <MarketPanel book={book} trades={market?.recentTrades} refPrice={displayPrice} error={marketErr} rows={9} />
              </>
            )}
            {drawer === "oracle" && <OraclePanel price={price} dexPrice={displayPrice} onClose={closeDrawer} />}
          </div>
        )}
      </aside>

      <div className="ws-rail" role="toolbar" aria-label="Panels" aria-orientation="vertical">
        {DRAWERS.map((d) => (
          <button key={d.key} className={`tool-btn ${drawer === d.key ? "on" : ""}`} aria-label={d.label} title={d.label} aria-pressed={drawer === d.key} onClick={() => setDrawer(drawer === d.key ? null : d.key)}>
            <Icon name={d.icon} size={22} />
          </button>
        ))}
      </div>

      <div className="ws-mobile-bar">
        <button className="tw-cta sell" onClick={() => openTicket("sell")}>Sell XLM</button>
        <button className="tw-cta buy" onClick={() => openTicket("buy")}>Buy XLM</button>
      </div>
    </div>
  );
}

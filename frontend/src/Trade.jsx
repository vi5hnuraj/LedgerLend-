import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createChart } from "lightweight-charts";
import { getCandles, getHistory, getOrderBook, getQuote } from "./api.js";
import MarketPanel from "./MarketPanel.jsx";
import { executeAction } from "./tx.js";
import { fmtNum, fmtUsd, fmtToken, fmtPct, shortHash, timeAgo } from "./format.js";
import AssetIcon from "./AssetIcon.jsx";
import { planLeverage, leverageSteps, MAX_LEVERAGE, MIN_LEVERAGE } from "./leverage.js";
import { ASSETS } from "./config.js";
import { MARKET_LOGOS, MARKET_GROUPS, PLANNED_MARKETS } from "./markets.js";

const SLIPPAGE_OPTIONS = [10, 50, 100]; // bps
const INTERVALS = [
  { key: "5m", sec: 300, label: "5m", limit: 288 },
  { key: "15m", sec: 900, label: "15m", limit: 192 },
  { key: "1h", sec: 3600, label: "1H", limit: 168 },
  { key: "4h", sec: 14400, label: "4H", limit: 90 },
  { key: "1d", sec: 86400, label: "1D", limit: 90 },
  { key: "1w", sec: 604800, label: "1W", limit: 52 },
  { key: "1m", sec: 2592000, label: "1M", limit: 24 },
];
const PCT_CHIPS = [25, 50, 75, 100];

const CHART_UP = "#34d399";
const CHART_DOWN = "#f472b6";
const GRID = "rgba(255,255,255,.05)";
const AXIS = "#6f619b";

// Compact bar timestamp for the legend: intraday bars show date + time,
// daily and coarser bars drop the clock so the row stays clear of the
// price scale.
const fmtBarTime = (ms, sec) => {
  const d = new Date(ms);
  return d.toLocaleString(
    "en-US",
    sec < 86400
      ? { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }
      : { month: "short", day: "numeric", year: "numeric" },
  );
};

/* ── candlestick chart (lightweight-charts) ────────────────────────────── */
// Professional OHLC chart over real Stellar DEX trades: candles with visible
// wicks, volume bars, right-side price scale, bottom time scale, crosshair
// with an OHLC legend, wheel/pinch zoom, and click-a-price for the ticket.
function CandleChart({ candles, intervalKey, sec, onPickPrice }) {
  const boxRef = useRef(null);
  const chartRef = useRef(null);
  const seriesRef = useRef(null);
  const volRef = useRef(null);
  const pickRef = useRef(onPickPrice);
  const fitKeyRef = useRef(null);
  const [hover, setHover] = useState(null); // bar under the crosshair

  pickRef.current = onPickPrice;

  useEffect(() => {
    if (!boxRef.current) return undefined;
    const chart = createChart(boxRef.current, {
      layout: {
        background: { color: "transparent" },
        textColor: AXIS,
        fontFamily: "var(--mono)",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: GRID },
        horzLines: { color: GRID },
      },
      crosshair: {
        mode: 0, // normal crosshair, both axes
        vertLine: { color: "rgba(167,139,250,.5)", width: 1, style: 2, labelBackgroundColor: "#a78bfa" },
        horzLine: { color: "rgba(167,139,250,.5)", width: 1, style: 2, labelBackgroundColor: "#a78bfa" },
      },
      rightPriceScale: { borderColor: "rgba(255,255,255,.08)" },
      timeScale: { borderColor: "rgba(255,255,255,.08)", timeVisible: true, secondsVisible: false, rightOffset: 4 },
      // Wheel/pinch zoom + drag-scroll on the plot; dragging the price axis
      // scales it, dragging the time axis pans it — TradingView behaviour.
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: { time: true, price: true }, mouseWheel: true, pinch: true },
      localization: {
        priceFormatter: (p) => (p >= 10 ? p.toFixed(2) : p.toFixed(4)),
      },
    });
    const series = chart.addCandlestickSeries({
      upColor: CHART_UP,
      downColor: CHART_DOWN,
      borderUpColor: CHART_UP,
      borderDownColor: CHART_DOWN,
      wickUpColor: CHART_UP,
      wickDownColor: CHART_DOWN,
      priceLineColor: "#a78bfa",
      priceLineWidth: 1,
      priceLineStyle: 2,
    });
    const vol = chart.addHistogramSeries({
      priceFormat: { type: "volume" },
      priceScaleId: "vol",
      lastValueVisible: false,
      priceLineVisible: false,
    });
    chart.priceScale("vol").applyOptions({
      scaleMargins: { top: 0.78, bottom: 0 },
      visible: false,
    });

    // OHLC legend follows the crosshair; leaving the plot resets it to the
    // latest bar.
    chart.subscribeCrosshairMove((param) => {
      const s = seriesRef.current;
      if (!param?.time || !param.seriesData || !s) {
        setHover(null);
        return;
      }
      const bar = param.seriesData.get(s);
      setHover(bar ? { ...bar, time: param.time } : null);
    });

    // Click anywhere on the plot → hand the price at the cursor to the ticket.
    chart.subscribeClick((param) => {
      const s = seriesRef.current;
      if (!param?.point || !s) return;
      const p = s.coordinateToPrice(param.point.y);
      if (p != null) pickRef.current?.(Number(p));
    });

    chartRef.current = chart;
    seriesRef.current = series;
    volRef.current = vol;

    const ro = new ResizeObserver(() => {
      if (boxRef.current) chart.applyOptions({ width: boxRef.current.clientWidth });
    });
    ro.observe(boxRef.current);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      volRef.current = null;
      setHover(null);
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    const vol = volRef.current;
    if (!series || !vol || !chart) return;
    if (!candles?.length) {
      series.setData([]);
      vol.setData([]);
      return;
    }
    // Chart wicks use the *clipped* bounds (plotHigh/plotLow) so one extreme
    // fill cannot flatten every other candle. Real high/low are kept in the
    // data and shown in the legend / stats, so nothing is silently changed.
    series.setData(
      candles.map((c) => ({
        time: c.time,
        open: c.open,
        high: c.plotHigh ?? c.high,
        low: c.plotLow ?? c.low,
        close: c.close,
      }))
    );
    vol.setData(
      candles.map((c) => ({
        time: c.time,
        value: c.volume,
        color: c.close >= c.open ? "rgba(52,211,153,.5)" : "rgba(244,114,158,.5)",
      }))
    );
    // Daily+ bars do not need the hour on the time axis.
    chart.applyOptions({ timeScale: { timeVisible: sec < 86400, secondsVisible: false } });
    // Re-fit only when the timeframe changes or data first arrives — never on
    // the live poll, which would yank the view back while the user is zoomed.
    if (fitKeyRef.current !== intervalKey) {
      fitKeyRef.current = intervalKey;
      chart.timeScale().fitContent();
    }
  }, [candles, intervalKey, sec]);

  useEffect(() => {
    const series = seriesRef.current;
    if (!series || !candles?.length) return;
    const last = candles[candles.length - 1];
    series.applyOptions({
      lastValueVisible: true,
      priceLineVisible: true,
      priceFormat: {
        type: "price",
        precision: last.close >= 10 ? 2 : 4,
        minMove: last.close >= 10 ? 0.01 : 0.0001,
      },
    });
  }, [candles, intervalKey]);

  // Legend: hovered bar, else the latest one.
  const bar = hover ?? (candles?.length ? candles[candles.length - 1] : null);
  const ivLabel = INTERVALS.find((i) => i.key === intervalKey)?.label || intervalKey;
  const fmtPx = (v) => (v >= 10 ? Number(v).toFixed(2) : Number(v).toFixed(4));
  const up = bar ? bar.close >= bar.open : true;
  const chg = bar && bar.open > 0 ? ((bar.close - bar.open) / bar.open) * 100 : 0;

  return (
    <>
      <div ref={boxRef} style={{ width: "100%", height: "100%" }} />
      <div className="tw-legend" aria-hidden="true">
        <span className="pair">XLM/USDC · {ivLabel}</span>
        {bar && (
          <>
            <span className="k">O</span>
            <span className={up ? "up" : "down"}>{fmtPx(bar.open)}</span>
            <span className="k">H</span>
            <span className={up ? "up" : "down"}>{fmtPx(bar.high)}</span>
            <span className="k">L</span>
            <span className={up ? "up" : "down"}>{fmtPx(bar.low)}</span>
            {bar.wickTrimmed > 0 && (
              <span className="k wick-note" title={`Real high/low kept: ${fmtPx(bar.high)} / ${fmtPx(bar.low)}. ${bar.wickTrimmed} extreme print(s) clipped from the wick only.`}>
                wick clipped
              </span>
            )}
            <span className="k">C</span>
            <span className={up ? "up" : "down"}>{fmtPx(bar.close)}</span>
            <span className={`chg ${up ? "up" : "down"}`}>
              {chg >= 0 ? "+" : ""}{chg.toFixed(2)}%
            </span>
            <span className="k">Vol</span>
            <span className="vol">
              {(bar.volume || 0) >= 1
                ? `${fmtNum(bar.volume, 0)} XLM`
                : (bar.volume || 0) > 0
                  ? `${fmtNum(bar.volume, 4)} XLM`
                  : "0 XLM"}
            </span>
            <span className="tm">{fmtBarTime((bar.time || 0) * 1000, sec)}</span>
          </>
        )}
      </div>
    </>
  );
}

/* ── order book row ────────────────────────────────────────────────────── */
/* ── main workspace ────────────────────────────────────────────────────── */
export default function Trade({ wallet, markets, account, config, onToast, refresh }) {
  const [side, setSide] = useState("buy"); // buy = spend USDC for XLM, sell = spend XLM for USDC
  const [amount, setAmount] = useState("");
  const [quote, setQuote] = useState(null);
  const [quoteErr, setQuoteErr] = useState(null);
  const [slippageBps, setSlippageBps] = useState(50);
  const [busy, setBusy] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [countdown, setCountdown] = useState(60);

  // "spot" = a plain DEX swap. "leverage" = post XLM, borrow USDC against it
  // at the pool's 65% LTV, buy more XLM — a real position settled by the
  // LendingPool contract, not a recorded ticket.
  const [tradeType, setTradeType] = useState("spot");
  const [lev, setLev] = useState(1.5);
  const [levStep, setLevStep] = useState(null); // index of the step currently signing

  // Hover parallax for the order ticket: the box leans toward the cursor.
  // The current shift is kept here as well as in CSS so the pointer position
  // can be measured against the box's *resting* edge — reading the live rect
  // would include the shift and make the box chase its own tail.
  const ticketRef = useRef(null);
  const shiftRef = useRef(0);

  const [intervalKey, setIntervalKey] = useState("15m");
  const [candles, setCandles] = useState(null);
  const [candleErr, setCandleErr] = useState(null);
  const [dropped, setDropped] = useState(0);
  const [trimmed, setTrimmed] = useState(0);
  const [dataQuality, setDataQuality] = useState(null);
  const [dqOpen, setDqOpen] = useState(false);
  // Price picked by clicking the chart — a reference for the ticket only.
  // LedgerLend submits market orders; there is no limit-order book on the ticket.
  const [chartPrice, setChartPrice] = useState(null);

  const [orderBook, setOrderBook] = useState(null);
  const [recentTrades, setRecentTrades] = useState([]);
  const [tradeMarkets, setTradeMarkets] = useState(null);
  const [marketErr, setMarketErr] = useState(null);

  const [history, setHistory] = useState([]);

  const price = markets?.price;
  const xlmPrice = Number(price?.price || 0);
  const stats24h = tradeMarkets?.stats24h || null;
  const reserves = markets?.reserves || [];

  const sec = INTERVALS.find((i) => i.key === intervalKey)?.sec ?? 900;
  const candleLimit = INTERVALS.find((i) => i.key === intervalKey)?.limit ?? 160;

  /* ── data loading ─────────────────────────────────────────────────── */
  const loadMarket = useCallback(async () => {
    try {
      const data = await getOrderBook();
      setOrderBook(data.book);
      setRecentTrades(data.recentTrades || []);
      setTradeMarkets(data);
      setMarketErr(null);
    } catch (e) {
      setMarketErr(e.message);
    }
  }, []);

  const loadCandles = useCallback(async (fresh = false) => {
    setCandleErr(null);
    try {
      const data = await getCandles(sec, candleLimit, fresh === true);
      setCandles(data.candles || []);
      setDropped(data.dropped || 0);
      setTrimmed(data.trimmed || 0);
      setDataQuality(data.dataQuality || null);
    } catch (e) {
      setCandles([]);
      setCandleErr(e.message);
      setDropped(0);
      setTrimmed(0);
      setDataQuality(null);
    }
  }, [sec, candleLimit]);

  // Click on the chart → mark that price in the ticket (reference only;
  // orders still execute at the best available DEX price).
  const pickChartPrice = useCallback((p) => {
    setChartPrice(p);
    onToast?.({
      kind: "ok",
      msg: `Chart price ${fmtUsd(p, 4)} marked in the ticket — LedgerLend trades as a market order at the best DEX price (no limit orders).`,
    });
  }, [onToast]);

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
    loadCandles();
    const id = setInterval(loadCandles, 60_000);
    return () => clearInterval(id);
  }, [loadCandles]);

  useEffect(() => { loadHistory(); }, [loadHistory]);

  /* debounced quote — spot only; a leverage ticket never takes a DEX quote
     up front because the swap is the last step of the chain. */
  useEffect(() => {
    if (tradeType === "leverage") {
      setQuote(null);
      setQuoteErr(null);
      return undefined;
    }
    const t = setTimeout(async () => {
      if (amount && Number(amount) > 0) {
        try {
          const q = await getQuote(side, amount);
          setQuote(q);
          setQuoteErr(null);
        } catch (e) {
          setQuote(null);
          setQuoteErr(e.message);
        }
      } else {
        setQuote(null);
        setQuoteErr(null);
      }
    }, 300);
    return () => clearTimeout(t);
  }, [side, amount, tradeType]);

  /* review-modal countdown */
  useEffect(() => {
    if (!modalOpen) { setCountdown(60); return undefined; }
    setCountdown(60);
    const id = setInterval(() => setCountdown((c) => Math.max(0, c - 1)), 1000);
    return () => clearInterval(id);
  }, [modalOpen]);

  /* ── derived ──────────────────────────────────────────────────────── */
  const payAsset = side === "buy" ? "USDC" : "XLM";
  const receiveAsset = side === "buy" ? "XLM" : "USDC";
  const maxPay = side === "buy"
    ? Number(account?.wallet?.USDC ?? 0)
    : Number(account?.wallet?.XLM ?? 0);

  const bestBid = orderBook?.bestBid;
  const bestAsk = orderBook?.bestAsk;
  const spread = bestBid != null && bestAsk != null ? bestAsk - bestBid : null;
  // Spread % is measured against the mid price, the standard convention:
  // (ask − bid) / ((ask + bid) / 2) × 100. It stays finite even if the ask side
  // is empty, and it matches what exchanges report as "spread %".
  const mid = bestBid != null && bestAsk != null ? (bestBid + bestAsk) / 2 : null;
  const spreadPct = spread != null && mid > 0 ? (spread / mid) * 100 : null;
  const bookIsWide = spreadPct != null && spreadPct >= 2;
  const bookDepth = useMemo(() => {
    const bids = orderBook?.bids || [];
    const asks = orderBook?.asks || [];
    const bidXlm = bids.reduce((s, b) => s + Number(b.amount || 0), 0);
    const askXlm = asks.reduce((s, a) => s + Number(a.amount || 0), 0);
    return { bidXlm, askXlm };
  }, [orderBook]);

  const change = useMemo(() => {
    if (!candles?.length) return null;
    const first = candles[0].close;
    const last = candles[candles.length - 1].close;
    if (!(first > 0)) return null;
    return ((last - first) / first) * 100;
  }, [candles]);

  const displayPrice = candles?.length ? candles[candles.length - 1].close : xlmPrice;

  // Market (last DEX print) vs the LedgerVM oracle TWAP — kept deliberately
  // separate so an unverified print is never presented as the oracle price.
  const oracleDiff = useMemo(() => {
    if (!(xlmPrice > 0) || !(displayPrice > 0)) return null;
    return ((displayPrice - xlmPrice) / xlmPrice) * 100;
  }, [displayPrice, xlmPrice]);

  const minReceive = quote?.receiveAmount
    ? Number(quote.receiveAmount) * (1 - slippageBps / 10000)
    : null;

  // Effective execution price in USDC per XLM vs the LedgerVM oracle price.
  const vsOracle = useMemo(() => {
    if (!quote || !(Number(quote.payAmount) > 0) || !(Number(quote.receiveAmount) > 0) || !(xlmPrice > 0)) return null;
    const eff = side === "buy"
      ? Number(quote.payAmount) / Number(quote.receiveAmount)   // USDC spent per XLM got
      : Number(quote.receiveAmount) / Number(quote.payAmount); // USDC got per XLM sold
    if (!(eff > 0)) return null;
    const diffPct = ((eff - xlmPrice) / xlmPrice) * 100;
    const worse = side === "buy" ? diffPct > 0 : diffPct < 0; // paying more / receiving less
    const mag = Math.abs(diffPct);
    const cls = worse ? (mag > 3 ? "bad" : mag > 1 ? "warn" : "good") : "good";
    const text = worse
      ? `${fmtPct(mag, 2)} worse than oracle`
      : mag < 0.01
        ? "In line with oracle"
        : `${fmtPct(mag, 2)} better than oracle`;
    return { cls, text, eff };
  }, [quote, side, xlmPrice]);

  /* ── ticket hover parallax ─────────────────────────────────────────── */
  const shiftTicket = (px) => {
    const el = ticketRef.current;
    if (!el) return;
    shiftRef.current = px;
    el.style.setProperty("--tw-shift", `${px.toFixed(2)}px`);
  };

  const onTicketMove = (e) => {
    const el = ticketRef.current;
    if (!el || e.pointerType === "touch") return;
    const r = el.getBoundingClientRect();
    if (!r.width) return;
    const restLeft = r.left - shiftRef.current; // where the box sits at rest
    const rel = (((e.clientX - restLeft) / r.width) * 2 - 1);
    shiftTicket(Math.max(-1, Math.min(1, rel)) * 10);
  };

  const onTicketLeave = () => shiftTicket(0);

  /* ── actions ──────────────────────────────────────────────────────── */
  const retryQuote = async () => {
    try {
      const q = await getQuote(side, amount);
      setQuote(q);
      setQuoteErr(null);
    } catch (e) {
      setQuoteErr(e.message);
    }
  };

  const openModal = () => {
    if (!wallet.account) { wallet.connect?.(); return; }
    if (quoteErr) { retryQuote(); return; } // clicking again retries the quote
    if (!quote || !(Number(amount) > 0)) return;
    setModalOpen(true);
  };

  const executeTrade = async () => {
    if (countdown <= 0) { setModalOpen(false); return; }
    setBusy(true);
    try {
      const res = await executeAction({
        user: wallet.account,
        mode: wallet.mode || "freighter",
        walletId: wallet.walletId,
        action: "trade",
        side,
        amount,
        slippageBps,
      });
      if (!res.ok) throw new Error(res.error || "Trade failed");
      onToast?.({ kind: "ok", msg: `Swapped ${quote?.payAmount || amount} ${payAsset} → ${quote?.receiveAmount || "?"} ${receiveAsset} ✓` });
      setAmount("");
      setQuote(null);
      setModalOpen(false);
      refresh();
      loadMarket();
      loadHistory();
      loadCandles(true); // pull the just-executed print into the chart now
    } catch (e) {
      onToast?.({ kind: "err", msg: e.message });
    } finally {
      setBusy(false);
    }
  };

  const setPercent = (pct) => {
    const v = (maxPay * pct) / 100;
    setAmount(String(Number(v.toFixed(pct === 100 ? 7 : 4))));
  };

  const ctaLabel = () => {
    if (!wallet.account) return "Connect Stellar Wallet";
    if (busy) return "Trading…";
    if (!(Number(amount) > 0)) return "Enter an amount";
    if (quoteErr) return "Quote unavailable — retry";
    if (!quote) return "Waiting for quote…";
    if (Number(quote.receiveAmount) <= 0) return "Not enough DEX liquidity";
    return `${side === "buy" ? "Buy" : "Sell"} XLM`;
  };

  /* ── leverage ─────────────────────────────────────────────────────── */
  const levPlan = useMemo(
    () =>
      planLeverage({
        collateralXlm: Number(amount) || 0,
        leverage: lev,
        xlmPrice,
        account,
        markets,
      }),
    [amount, lev, xlmPrice, account, markets],
  );

  const levSteps = useMemo(() => leverageSteps(levPlan, { slippageBps }), [levPlan, slippageBps]);

  const levCtaLabel = () => {
    if (!wallet.account) return "Connect Stellar Wallet";
    if (busy && levStep != null) return `${levStep + 1}/${levSteps.length} · ${levSteps[levStep]?.label || "Signing…"}`;
    if (!levPlan.ok) return levPlan.reasons[0] || "Cannot open position";
    return `Open ${levPlan.leverage.toFixed(2)}x long`;
  };

  // Open a leverage position: post collateral → borrow USDC → buy XLM.
  // Every step is its own wallet signature and its own on-chain transaction,
  // so a failure part-way leaves a state you can close from Lend (withdraw
  // the collateral, or repay the debt) rather than a stuck position.
  const executeLeverage = async () => {
    if (!wallet.account) { wallet.connect?.(); return; }
    if (!levPlan.ok) { onToast?.({ kind: "err", msg: levPlan.reasons[0] }); return; }
    setBusy(true);
    let failedAt = -1;
    try {
      for (let i = 0; i < levSteps.length; i += 1) {
        const { label, ...params } = levSteps[i];
        failedAt = i;
        setLevStep(i);
        const res = await executeAction({
          user: wallet.account,
          mode: wallet.mode || "freighter",
          walletId: wallet.walletId,
          ...params,
        });
        if (!res.ok) throw new Error(res.error || `${label} failed`);
      }
      failedAt = -1;
      onToast?.({
        kind: "ok",
        msg:
          `Opened ${levPlan.leverage.toFixed(2)}x long · ${levPlan.collateralXlm.toFixed(4)} XLM collateral · ` +
          `borrowed ${levPlan.borrowUsdc.toFixed(4)} USDC ✓`,
      });
      setAmount("");
      refresh();
      loadMarket();
      loadHistory();
      loadCandles(true);
    } catch (e) {
      const where = failedAt >= 0 ? ` — failed at “${levSteps[failedAt].label}”` : "";
      onToast?.({ kind: "err", msg: `${e.message}${where}` });
    } finally {
      setBusy(false);
      setLevStep(null);
    }
  };

  /* ── render ───────────────────────────────────────────────────────── */
  return (
    <div style={{ padding: "24px 24px 40px" }}>
      <div className="trade-ws">
        {/* ── left column: chart + book + bottom tabs ── */}
        <div className="tw-main">
          {/* chart card */}
          <div className="chart-card" style={{ paddingBottom: 0 }}>
            <div className="tw-head">
              <div className="tw-pair">
                <AssetIcon sym="XLM" size={40} />
                <div>
                  <div className="tw-pair-name">XLM / USDC</div>
                  <div className="tw-pair-sub">
                    <span>Stellar DEX · testnet</span>
                    <span className={`tw-live ${marketErr ? "stale" : ""}`}>
                      <span className="dot" />
                      {marketErr ? "reconnecting" : "live"}
                    </span>
                  </div>
                </div>
              </div>
              <div className="tw-quote">
                <div className="tw-price" style={{ color: change == null ? undefined : change >= 0 ? "var(--up)" : "var(--pink)" }}>
                  {fmtUsd(displayPrice, 4)}
                </div>
                {change != null && (
                  <div className={`tw-change ${change >= 0 ? "up" : "down"}`}>
                    <span className="chip">{change >= 0 ? "+" : ""}{fmtPct(change, 3)}</span>
                    <span className="win">over {intervalKey}</span>
                  </div>
                )}
              </div>
            </div>

            <div className="tw-bar">
              <div className="tw-intervals">
                {INTERVALS.map((i) => (
                  <button
                    key={i.key}
                    className={intervalKey === i.key ? "active" : ""}
                    onClick={() => setIntervalKey(i.key)}
                  >
                    {i.label}
                  </button>
                ))}
              </div>
              <div className="spacer" />
              <span className="tw-venue">
                {price?.journalDigest ? "✓ proof-backed" : "unverified"} · {candles?.length ?? 0} candles · real DEX trades
              </span>
            </div>

            <div className="tw-chart">
              {candles?.length ? (
                <CandleChart
                  candles={candles}
                  intervalKey={intervalKey}
                  sec={sec}
                  onPickPrice={pickChartPrice}
                />
              ) : (
                <div className="tw-chart-empty">
                  {candleErr
                    ? `Candle history unavailable — ${candleErr}`
                    : "Loading XLM/USDC history…"}
                </div>
              )}
            </div>

            {/* ── market info strip: bid / ask / spread / volume ── */}
            <div className="tw-mktinfo">
              <div className="tw-mi">
                <span className="k">Best bid</span>
                <span className="v up">{bestBid != null ? fmtUsd(bestBid, 4) : "—"}</span>
              </div>
              <div className="tw-mi">
                <span className="k">Best ask</span>
                <span className="v down">{bestAsk != null ? fmtUsd(bestAsk, 4) : "—"}</span>
              </div>
              <div className={`tw-mi ${bookIsWide ? "wide" : ""}`}>
                <span className="k">Spread</span>
                <span className="v">{spread != null ? fmtUsd(spread, 4) : "—"}</span>
                <span className="sub">
                  {spreadPct != null ? `${fmtPct(spreadPct, 2)} of mid` : "—"}
                  {bookIsWide && <em className="wide-flag">wide · low liquidity</em>}
                </span>
              </div>
              <div className="tw-mi">
                <span className="k">24h volume (DEX)</span>
                <span className="v">{stats24h?.volumeBase != null ? fmtToken(stats24h.volumeBase, 0) : fmtToken(price?.baseVolume ?? 0, 0)} XLM</span>
                <span className="sub">{stats24h?.volumeQuote != null ? fmtUsd(stats24h.volumeQuote) : fmtUsd(price?.quoteVolume ?? 0)} USDC · {stats24h?.trades ?? 0} trades</span>
              </div>
              <div className="tw-mi">
                <span className="k">24h high / low</span>
                <span className="v">{stats24h?.high != null ? fmtUsd(stats24h.high, 4) : "—"} / {stats24h?.low != null ? fmtUsd(stats24h.low, 4) : "—"}</span>
                <span className="sub">{stats24h?.changePct != null ? `${stats24h.changePct >= 0 ? "+" : ""}${fmtPct(stats24h.changePct, 2)}` : "—"}</span>
              </div>
              <div className="tw-mi">
                <span className="k">Book depth</span>
                <span className="v">{fmtToken(bookDepth.bidXlm, 0)} / {fmtToken(bookDepth.askXlm, 0)}</span>
                <span className="sub">XLM bid / ask</span>
              </div>
            </div>

            {/* ── LedgerVM oracle card (clearly distinct from DEX market price) ── */}
            <div className="tw-oracle">
              <div className="tw-oracle-head">
                <span className="tw-oracle-title">LedgerVM verified oracle</span>
                <span className={`tw-oracle-status ${price?.journalDigest ? "verified" : "unverified"}`}>
                  {price?.journalDigest ? "✓ proof-backed" : "unverified"}
                </span>
              </div>
              <div className="tw-oracle-grid">
                <div className="tw-og">
                  <span className="k">TWAP (verified)</span>
                  <span className="v">{fmtUsd(xlmPrice, 4)}</span>
                </div>
                <div className="tw-og">
                  <span className="k">VWAP</span>
                  <span className="v">{fmtUsd(Number(price?.vwap || 0), 4)}</span>
                </div>
                <div className="tw-og">
                  <span className="k">DEX market price</span>
                  <span className="v">{fmtUsd(displayPrice, 4)}</span>
                </div>
                <div className="tw-og">
                  <span className="k">DEX vs oracle</span>
                  <span className={`v ${oracleDiff == null ? "" : oracleDiff >= 0 ? "up" : "down"}`}>
                    {oracleDiff == null ? "—" : `${oracleDiff >= 0 ? "+" : ""}${fmtPct(oracleDiff, 2)}`}
                  </span>
                </div>
                <div className="tw-og">
                  <span className="k">Ledger range</span>
                  <span className="v mono">{price?.startLedger ?? "—"}–{price?.endLedger ?? "—"}</span>
                </div>
                <div className="tw-og">
                  <span className="k">Proof trades</span>
                  <span className="v">{price?.tradeCount ?? 0}</span>
                </div>
              </div>
              <div className="tw-oracle-note">
                DEX market price is the latest Stellar DEX print. LedgerVM TWAP is the proof-verified price over the ledger window above. They are different measurements — do not treat a DEX print as the verified price.
              </div>
            </div>

            {/* ── data quality (expandable) ── */}
            <div className="tw-dq">
              <button className="tw-dq-toggle" onClick={() => setDqOpen((o) => !o)} aria-expanded={dqOpen}>
                <span>Data quality</span>
                <span className="tw-dq-summary">
                  {dataQuality
                    ? `${dataQuality.windowTrades} window trades · ${dataQuality.usedTrades} used · ${dataQuality.oddPrintsFiltered} odd prints filtered · ${dataQuality.extremeWickPrints} extreme wicks trimmed · ${dataQuality.wickClippedCandles} candles clipped`
                    : `${dropped} odd prints filtered · ${trimmed} extreme wicks trimmed`}
                </span>
                <span className="tw-dq-caret">{dqOpen ? "▲" : "▼"}</span>
              </button>
              {dqOpen && (
                <div className="tw-dq-body">
                  {dataQuality ? (
                    <>
                      <div className="tw-dq-row"><span className="k">Window trades</span><span className="v">{dataQuality.windowTrades}</span><span className="d">All real Stellar DEX fills inside the requested interval window.</span></div>
                      <div className="tw-dq-row"><span className="k">Used trades</span><span className="v">{dataQuality.usedTrades}</span><span className="d">Fills that survived the level and spike filters and form the candles.</span></div>
                      <div className="tw-dq-row"><span className="k">Odd prints filtered</span><span className="v">{dataQuality.oddPrintsFiltered}</span><span className="d">Prints more than {dataQuality.levelTolerancePct}% away from the running {dataQuality.levelWindow}-trade median (re-checked every {dataQuality.levelRerun} trades). Protects against stray fills far from the market.</span></div>
                      <div className="tw-dq-row"><span className="k">Level filter</span><span className="v">{dataQuality.levelFiltered}</span><span className="d">Removed by the median-distance (level) filter.</span></div>
                      <div className="tw-dq-row"><span className="k">Spike filter</span><span className="v">{dataQuality.spikeFiltered}</span><span className="d">Removed by the {dataQuality.spikeTolerancePct}% single-print spike filter.</span></div>
                      <div className="tw-dq-row"><span className="k">Extreme wick prints</span><span className="v">{dataQuality.extremeWickPrints}</span><span className="d">Prints outside the {dataQuality.wickTolerancePct}% wick tolerance; they stay in the body and volume but are excluded from high/low.</span></div>
                      <div className="tw-dq-row"><span className="k">Wick-clipped candles</span><span className="v">{dataQuality.wickClippedCandles}</span><span className="d">Candles whose displayed wick was clipped to nearby prints. Real high/low are still reported in the legend.</span></div>
                      <div className="tw-dq-row"><span className="k">Candles</span><span className="v">{candles?.length ?? 0}</span><span className="d">{intervalKey} bars over real DEX trades.</span></div>
                    </>
                  ) : (
                    <div className="tw-dq-row"><span className="d">Data quality details load with the candles.</span></div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* order book + trade tape: real Horizon data in an exchange layout */}
          <div className="chart-card" style={{ padding: 0 }}>
            <MarketPanel
              book={orderBook}
              trades={recentTrades}
              refPrice={xlmPrice}
              error={marketErr}
              rows={9}
            />
          </div>

          {/* bottom: trade history */}
          <div className="chart-card" style={{ padding: 0 }}>
            <div className="tw-tabs">
              <button className="tw-tab active" onClick={loadHistory}>
                Trade history
              </button>
            </div>

            <div className="tw-panel">
              {!wallet.account && (
                <div className="tt-hint">Connect a wallet to see your trade history.</div>
              )}
              {wallet.account && !history.length && (
                <div className="tt-hint">No trades yet through LedgerLend — swap on the ticket to get started.</div>
              )}
              <div className="tw-hist">
                {history.slice(0, 20).map((t) => (
                  <div className="tw-hist-row" key={t.id}>
                    <span className={`sd ${t.detail?.includes("→") ? "" : ""}`} style={{
                      fontSize: 9, fontWeight: 800, padding: "3px 9px", borderRadius: 999,
                      background: "rgba(167,139,250,.16)", color: "#c4b5fd",
                    }}>SWAP</span>
                    <div className="main">
                      <div className="t1">
                        <span>{t.detail}</span>
                        <span className="muted" style={{ fontSize: 11 }}>{t.status}</span>
                      </div>
                      <div className="t2">
                        <span>{timeAgo(t.ts)}</span>
                        {t.hash && <span className="mono" title={t.hash}>{shortHash(t.hash)}</span>}
                      </div>
                    </div>
                    <div className="right">
                      <div className="big">{fmtUsd(t.amount, 2)}</div>
                      <div className="small">{t.mode === "demo" ? "demo key" : "wallet"}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* ── markets: all ten listed, only XLM/USDC tradeable ── */}
          <div className="chart-card tw-markets">
            <div className="tw-mk-head">
              <div>
                <div className="tw-mk-title">Markets</div>
                <div className="tw-mk-sub">
                  XLM/USDC is the only pair live on the Stellar DEX today — real order book and real candles, with XLM
                  priced by LedgerVM&apos;s proof-verified TWAP and USDC held at a protected $1 peg. The others are
                  planned: they get listed once a trusted oracle can verify their price, and until then they have no
                  contract, no liquidity and no price.
                </div>
              </div>
              <div className="tw-mk-legend" aria-hidden="true">
                <span><i className="live" />Live</span>
                <span><i className="planned" />Planned</span>
              </div>
            </div>

            <div className="tw-mk-groups">
              {MARKET_GROUPS.map((g) => (
                <div className="tw-mk-group" key={g.key}>
                  <div className="tw-mk-label">
                    {g.label}
                    <em>{g.symbols.length} asset{g.symbols.length > 1 ? "s" : ""}</em>
                  </div>
                  <div className="tw-mk-rows">
                    {g.symbols.map((sym) => {
                      const live = Boolean(ASSETS[sym]);
                      const name = ASSETS[sym]?.name ?? PLANNED_MARKETS.find((m) => m.sym === sym)?.name ?? sym;
                      const goTicket = () =>
                        document.querySelector(".tw-ticket")?.scrollIntoView({ behavior: "smooth", block: "start" });
                      return (
                        <div
                          key={sym}
                          className={`tw-mk-row ${live ? "live" : "planned"}`}
                          role={live ? "button" : undefined}
                          tabIndex={live ? 0 : undefined}
                          onClick={live ? goTicket : undefined}
                          onKeyDown={live ? (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); goTicket(); } } : undefined}
                        >
                          <span className="tw-mk-logo">
                            <img src={MARKET_LOGOS[sym]} alt="" width="28" height="28" loading="lazy" decoding="async" />
                          </span>
                          <span className="tw-mk-sym">{sym}</span>
                          <span className="tw-mk-name">{name}</span>
                          <span className={`tw-mk-pill ${live ? "live" : "planned"}`}>{live ? "Live" : "Planned"}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* ── right column: order ticket ── */}
        <div
          className="tw-ticket"
          ref={ticketRef}
          onPointerMove={onTicketMove}
          onPointerLeave={onTicketLeave}
        >
          <div className="tw-ticket-head">
            <div className="tw-ticket-title">
              <span>Order ticket</span>
              <span className="sub">
                {tradeType === "leverage" ? "collateralized long · LendingPool" : "Stellar DEX path payment"}
              </span>
            </div>
            <div className="tw-mode">
              <button
                className={tradeType === "spot" ? "active" : ""}
                onClick={() => { setTradeType("spot"); setAmount(""); setQuote(null); setQuoteErr(null); setLevStep(null); }}
              >
                Spot
              </button>
              <button
                className={tradeType === "leverage" ? "active" : ""}
                onClick={() => { setTradeType("leverage"); setAmount(""); setQuote(null); setQuoteErr(null); }}
              >
                Leverage <span className="tag">Lend</span>
              </button>
            </div>
            {tradeType === "spot" && (
              <div className="tw-side">
                <button className={`buy ${side === "buy" ? "active" : ""}`} onClick={() => { setSide("buy"); setAmount(""); setQuote(null); setQuoteErr(null); }}>
                  Buy XLM
                </button>
                <button className={`sell ${side === "sell" ? "active" : ""}`} onClick={() => { setSide("sell"); setAmount(""); setQuote(null); setQuoteErr(null); }}>
                  Sell XLM
                </button>
              </div>
            )}
          </div>

          <div className="tw-ticket-body">
            {/* ── leverage: post XLM, borrow USDC at the pool's LTV, buy XLM ── */}
            {tradeType === "leverage" && (
              <div className="lev">
                <div className="lev-input">
                  <div className="tw-box-top">
                    <span>Collateral</span>
                    <span className="bal">
                      {fmtToken(levPlan.walletXlm, 4)} XLM
                      <span className="tw-chips">
                        <button onClick={() => setAmount(String(Number((levPlan.walletXlm * 0.5).toFixed(4))))}>50%</button>
                        <button onClick={() => setAmount(String(Number((levPlan.walletXlm * 0.9).toFixed(4))))}>90%</button>
                      </span>
                    </span>
                  </div>
                  <div className="tw-amount">
                    <input
                      type="number" min="0" step="any" placeholder="0.0"
                      value={amount}
                      onChange={(e) => setAmount(e.target.value)}
                    />
                    <span className="tw-sym"><AssetIcon sym="XLM" size={16} />XLM</span>
                  </div>
                  <div className="tw-usd">
                    {Number(amount) > 0 ? `≈ ${fmtUsd(levPlan.collateralUsd, 2)}` : "Enter the XLM to post"}
                  </div>
                </div>

                <div className="lev-slider">
                  <div className="lev-slider-top">
                    <span className="k">Leverage</span>
                    <span className={`lev-risk ${levPlan.risk.key}`}>{levPlan.risk.label}</span>
                  </div>
                  <div className="lev-slider-row">
                    <b>{levPlan.leverage.toFixed(2)}x</b>
                    <input
                      type="range"
                      min={MIN_LEVERAGE}
                      max={MAX_LEVERAGE}
                      step="0.05"
                      value={lev}
                      onChange={(e) => setLev(Number(e.target.value))}
                    />
                    <span className="lev-max">{MAX_LEVERAGE.toFixed(2)}x max</span>
                  </div>
                  <div className="lev-slider-hint">
                    Capped at {MAX_LEVERAGE.toFixed(2)}x — the pool lends up to 65% against XLM. Nothing is looped or re-collateralised.
                  </div>
                </div>

                <div className="tw-quote lev-readout">
                  <div className="tw-qrow">
                    <span className="k">You post</span>
                    <span className="v">{fmtToken(levPlan.collateralXlm, 4)} XLM · {fmtUsd(levPlan.collateralUsd, 2)}</span>
                  </div>
                  <div className="tw-qrow">
                    <span className="k">Borrow from pool</span>
                    <span className="v">{fmtToken(levPlan.borrowUsdc, 4)} USDC</span>
                  </div>
                  <div className="tw-qrow">
                    <span className="k">Buy on DEX</span>
                    <span className="v">≈ {fmtToken(levPlan.borrowUsdc, 4)} USDC → XLM</span>
                  </div>
                  <div className="tw-qrow total">
                    <span className="k">XLM exposure</span>
                    <span className="v">
                      {fmtToken(levPlan.collateralXlm + (levPlan.borrowUsdc / (xlmPrice || 1)), 4)} XLM · {fmtUsd(levPlan.exposureUsd, 2)}
                    </span>
                  </div>
                  <div className="tw-qrow">
                    <span className="k">Health factor after</span>
                    <span className={`v ${levPlan.healthFactor == null ? "" : levPlan.healthFactor < 1.25 ? "bad" : levPlan.healthFactor < 1.6 ? "warn" : "good"}`}>
                      {levPlan.collateralXlm > 0
                        ? `${levPlan.healthFactor == null ? "—" : levPlan.healthFactor.toFixed(2)}${
                            levPlan.currentHealthFactor != null ? ` · now ${levPlan.currentHealthFactor.toFixed(2)}` : ""
                          }`
                        : "—"}
                    </span>
                  </div>
                  <div className="tw-qrow">
                    <span className="k">Liquidation price</span>
                    <span className={`v ${levPlan.liqDropPct != null && levPlan.liqDropPct < 10 ? "bad" : ""}`}>
                      {levPlan.collateralXlm > 0 && levPlan.liquidationXlmPrice != null
                        ? `${fmtUsd(levPlan.liquidationXlmPrice, 4)} · ${levPlan.liqDropPct?.toFixed(1) ?? "—"}% below oracle`
                        : "—"}
                    </span>
                  </div>
                </div>

                {levPlan.collateralXlm > 0 && levPlan.reasons.length > 0 && (
                  <div className="tw-alert err">{levPlan.reasons[0]}</div>
                )}

                {levSteps.length > 0 ? (
                  <ol className="lev-steps">
                    {levSteps.map((s, i) => (
                      <li key={s.label} className={busy && levStep === i ? "on" : busy && levStep > i ? "done" : ""}>
                        {s.label}
                      </li>
                    ))}
                  </ol>
                ) : (
                  <div className="lev-steps-empty">Enter collateral to see the on-chain steps.</div>
                )}

                <button
                  className={`tw-cta ${!wallet.account ? "neutral" : "lev"}`}
                  disabled={busy || (!!wallet.account && !levPlan.ok)}
                  onClick={executeLeverage}
                >
                  {levCtaLabel()}
                </button>

                <div className="tw-note">
                  Real position: collateral and debt settle in the LendingPool contract, the buy settles on the
                  Stellar DEX. Borrowing costs the pool's borrow APR; if health factor falls below 1.00 the
                  position is liquidated on chain. Testnet only, no real value.
                </div>
              </div>
            )}

            {tradeType === "spot" && (
            <>
            {/* price picked from the chart — reference only, market order */}
            {chartPrice != null && (
              <button
                type="button"
                className="tw-chart-price"
                title="LedgerLend executes market orders at the best available DEX price — this is a reference, not a limit order. Click to clear."
                onClick={() => setChartPrice(null)}
              >
                <span className="k">Chart price</span>
                <b>{fmtUsd(chartPrice, 4)}</b>
                <span className="hint">reference · market order</span>
                <span className="x">✕</span>
              </button>
            )}
            {/* pay box */}
            <div className="tw-box">
              <div className="tw-box-top">
                <span>You pay</span>
                <span className="bal">
                  {fmtToken(maxPay, 4)} {payAsset}
                  <span className="tw-chips">
                    {PCT_CHIPS.map((p) => (
                      <button key={p} onClick={() => setPercent(p)}>{p === 100 ? "MAX" : `${p}%`}</button>
                    ))}
                  </span>
                </span>
              </div>
              <div className="tw-amount">
                <input
                  type="number" min="0" step="any" placeholder="0.0"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter" && quote) openModal(); }}
                />
                <span className="tw-sym"><AssetIcon sym={payAsset} size={16} />{payAsset}</span>
              </div>
              <div className="tw-usd">
                {Number(amount) > 0
                  ? `≈ ${fmtUsd(Number(amount) * (payAsset === "USDC" ? 1 : displayPrice), 2)}`
                  : "Enter an amount"}
              </div>
            </div>

            {/* flip */}
            <div className="tw-flip-row">
              <button
                className="tw-flip"
                title="Flip direction"
                onClick={() => {
                  const next = side === "buy" ? "sell" : "buy";
                  const carried = quote?.receiveAmount ? String(Number(quote.receiveAmount).toFixed(4)) : "";
                  setSide(next);
                  setAmount(carried);
                  setQuote(null);
                  setQuoteErr(null);
                }}
              >⇅</button>
            </div>

            {/* receive box */}
            <div className="tw-box recv">
              <div className="tw-box-top"><span>You receive (est.)</span></div>
              <div className="tw-amount">
                <span className="fixed" style={{ color: quote && Number(quote.receiveAmount) > 0 ? "var(--up)" : "var(--faint)" }}>
                  {quote ? fmtToken(quote.receiveAmount, 4) : "—"}
                </span>
                <span className="tw-sym"><AssetIcon sym={receiveAsset} size={16} />{receiveAsset}</span>
              </div>
              <div className="tw-usd">
                {quote && Number(quote.receiveAmount) > 0
                  ? `≈ ${fmtUsd(Number(quote.receiveAmount) * (receiveAsset === "USDC" ? 1 : displayPrice), 2)}`
                  : "Quote appears as you type"}
              </div>
            </div>

            {quoteErr && <div className="tw-alert err">{quoteErr}</div>}

            {/* quote details */}
            <div className="tw-quote">
              <div className="tw-qrow">
                <span className="k">Rate</span>
                <span className="v">{quote ? `${fmtUsd(quote.rate, 4)} ${receiveAsset}/${payAsset}` : "—"}</span>
              </div>
              <div className="tw-qrow">
                <span className="k">Execution vs oracle</span>
                <span className={`v ${vsOracle?.cls || ""}`}>
                  {vsOracle ? vsOracle.text : "—"}
                </span>
              </div>
              <div className="tw-qrow">
                <span className="k">Slippage limit</span>
                <span className="v">
                  <span className="tw-slippage">
                    {SLIPPAGE_OPTIONS.map((b) => (
                      <button key={b} className={slippageBps === b ? "active" : ""} onClick={() => setSlippageBps(b)}>
                        {(b / 100).toFixed(1)}%
                      </button>
                    ))}
                  </span>
                </span>
              </div>
              <div className="tw-qrow">
                <span className="k">Minimum received</span>
                <span className="v">{minReceive != null ? `${fmtToken(minReceive, 4)} ${receiveAsset}` : "—"}</span>
              </div>
              <div className="tw-qrow">
                <span className="k">Network fee</span>
                <span className="v good">~0.00001 XLM</span>
              </div>
            </div>

            <button
              className={`tw-cta ${!wallet.account ? "neutral" : side}`}
              disabled={busy || (!!wallet.account && (!(Number(amount) > 0) || (!quote && !quoteErr)))}
              onClick={openModal}
            >
              {ctaLabel()}
            </button>

            <div className="tw-note">
              Settles on the Stellar DEX as a strict-send path payment with min-receive
              protection. Real XLM and Circle testnet USDC — testnet only, no real value.
            </div>
            </>
            )}
          </div>
        </div>
      </div>

      {/* mobile sticky buy/sell bar */}
      <div className="tw-mobile-bar">
        <button className="buy" onClick={() => { setSide("buy"); document.querySelector(".tw-ticket")?.scrollIntoView({ behavior: "smooth" }); }}>
          Buy XLM
        </button>
        <button className="sell" onClick={() => { setSide("sell"); document.querySelector(".tw-ticket")?.scrollIntoView({ behavior: "smooth" }); }}>
          Sell XLM
        </button>
      </div>

      {/* review modal */}
      {modalOpen && quote && (
        <div className="modal-overlay" onClick={() => setModalOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Review trade</h3>
              <button className="modal-x" onClick={() => setModalOpen(false)}>✕</button>
            </div>
            <div className="modal-swap">
              <div className="side-col">
                <div className="lbl">You pay</div>
                <div className="amt">{fmtToken(quote.payAmount, 4)} {payAsset}</div>
              </div>
              <div className="arrow">→</div>
              <div className="side-col">
                <div className="lbl">You receive</div>
                <div className="amt recv">{fmtToken(quote.receiveAmount, 4)} {receiveAsset}</div>
              </div>
            </div>
            <div className={`modal-count ${countdown <= 10 ? "expired" : ""}`}>
              <span>Quote expires in</span>
              <b>{countdown}s</b>
              {countdown <= 10 && <span>— price may have moved</span>}
            </div>
            <div className="modal-rows">
              <div className="modal-row">
                <span className="modal-k">Rate</span>
                <span className="modal-v">{fmtUsd(quote.rate, 4)} {receiveAsset} per {payAsset}</span>
              </div>
              <div className="modal-row">
                <span className="modal-k">Slippage tolerance</span>
                <span className="modal-v">{fmtPct(slippageBps / 100)}</span>
              </div>
              <div className="modal-row">
                <span className="modal-k">Minimum received</span>
                <span className="modal-v">{fmtToken(minReceive, 4)} {receiveAsset}</span>
              </div>
              <div className="modal-row">
                <span className="modal-k">Venue</span>
                <span className="modal-v">Stellar DEX (testnet)</span>
              </div>
              <div className="modal-row">
                <span className="modal-k">Settlement</span>
                <span className="modal-v mono" style={{ fontSize: 11 }}>{wallet.account ? `${wallet.account.slice(0, 8)}…${wallet.account.slice(-6)}` : "—"}</span>
              </div>
            </div>
            <div className="modal-foot">
              <button className="ap-cta" disabled={busy || countdown <= 0} onClick={executeTrade}>
                {busy ? "Trading…" : countdown <= 0 ? "Quote expired — go back" : `Confirm ${side === "buy" ? "Buy" : "Sell"} XLM`}
              </button>
              <div className="modal-expire">
                A Stellar path payment is submitted from your wallet. Minimum receive protects you from slippage.
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

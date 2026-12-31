import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { createChart } from "lightweight-charts";
import { fmtNum } from "../format.js";
import { token, useTheme } from "../theme.js";
import { STUDIES } from "./indicators.js";

const fmtPx = (v) => (v >= 10 ? Number(v).toFixed(2) : Number(v).toFixed(4));
const signed = (v, text) => `${v >= 0 ? "+" : "−"}${text}`;

// Series options per chart type, resolved from the active theme's tokens.
const SERIES = {
  candles: (up, down) => ["addCandlestickSeries", { upColor: up, downColor: down, borderUpColor: up, borderDownColor: down, wickUpColor: up, wickDownColor: down }],
  hollow: (up, down) => ["addCandlestickSeries", { upColor: "transparent", downColor: down, borderUpColor: up, borderDownColor: down, wickUpColor: up, wickDownColor: down }],
  bars: (up, down) => ["addBarSeries", { upColor: up, downColor: down, thinBars: false }],
  line: () => ["addLineSeries", { color: token("--accent"), lineWidth: 2 }],
  area: () => ["addAreaSeries", { lineColor: token("--accent"), topColor: token("--accent-soft"), bottomColor: "transparent", lineWidth: 2 }],
};

const HINTS = {
  trend: ["Trend line: click the first point", "Click the second point"],
  measure: ["Measure: click the start point", "Click the end point"],
  hline: ["Horizontal line: click a price"],
};

/* ── chart (lightweight-charts) over real Stellar DEX trades ────────────── */
// OHLC legend, volume, studies, drawings, and click-a-price for the ticket.
// `dataKey` names the interval the candles belong to: the view is only re-framed
// when it (or `fit`) changes, never on a live poll, so a zoomed view stays put.
const CandleChart = forwardRef(function CandleChart(
  { candles, dataKey, fit, sec, label, type, studies, volume, scaleMode, tool, onToolDone, magnet, drawings, onDraw, onPickPrice, children },
  ref,
) {
  const theme = useTheme();
  const boxRef = useRef(null);
  const chartRef = useRef(null);
  const mainRef = useRef(null);
  const volRef = useRef(null);
  const liveRef = useRef({});
  const framedRef = useRef(null);
  const [epoch, setEpoch] = useState(0); // bumps whenever the main series is rebuilt
  const [hoverTime, setHoverTime] = useState(null);
  const [cursor, setCursor] = useState(null); // crosshair point while drawing
  const [start, setStart] = useState(null); // first click of a two-point tool
  const [measured, setMeasured] = useState(null);

  const byTime = useMemo(() => new Map(candles.map((c, i) => [c.time, i])), [candles]);
  const last = candles[candles.length - 1];
  liveRef.current = { candles, byTime, last, tool, magnet, start, dataKey, onPickPrice, onDraw, onToolDone };

  const frame = (whole) => {
    const chart = chartRef.current;
    const count = liveRef.current.candles.length;
    if (!chart || !count) return;
    const bars = Math.max(40, Math.floor((boxRef.current?.clientWidth || 600) / 7));
    if (whole || count <= bars) chart.timeScale().fitContent();
    else chart.timeScale().setVisibleLogicalRange({ from: count - bars, to: count + 4 });
  };

  useEffect(() => {
    const chart = createChart(boxRef.current, {
      autoSize: true,
      crosshair: { mode: 0 },
      timeScale: { rightOffset: 4, secondsVisible: false },
      // Wheel/pinch zoom and drag-scroll on the plot; dragging an axis scales it.
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      localization: { priceFormatter: fmtPx },
    });
    const vol = chart.addHistogramSeries({
      priceFormat: { type: "volume" },
      priceScaleId: "vol",
      lastValueVisible: false,
      priceLineVisible: false,
    });
    chart.priceScale("vol").applyOptions({ scaleMargins: { top: 0.8, bottom: 0 }, visible: false });

    // The point under the pointer: bar time (the latest bar past the right
    // edge) and price, snapped to that bar's nearest OHLC value by the magnet.
    const pointAt = (param) => {
      const s = mainRef.current;
      const live = liveRef.current;
      if (!s || !param?.point || !live.last) return null;
      const time = param.time ?? live.last.time;
      let price = s.coordinateToPrice(param.point.y);
      if (price == null) return null;
      const bar = live.candles[live.byTime.get(time)];
      if (live.magnet && bar) {
        price = [bar.open, bar.high, bar.low, bar.close].reduce((a, b) => (Math.abs(b - price) < Math.abs(a - price) ? b : a));
      }
      return { time, price: Number(price) };
    };

    chart.subscribeCrosshairMove((param) => {
      setHoverTime(param?.time ?? null);
      if (liveRef.current.start) setCursor(pointAt(param));
    });

    // Native clicks rather than chart.subscribeClick, which drops any click that
    // lands within half a second of the previous one — even at another point.
    const box = boxRef.current;
    let press = null;
    const onPress = (e) => { press = { x: e.clientX, y: e.clientY }; };
    const onClick = (e) => {
      const dragged = press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 4;
      const rect = box.getBoundingClientRect();
      const [x, y] = [e.clientX - rect.left, e.clientY - rect.top];
      const scale = chart.timeScale();
      const onPlot = x <= scale.width() && y <= rect.height - scale.height();
      if (dragged || !onPlot || e.target.closest("a")) return;

      const live = liveRef.current;
      const at = pointAt({ point: { x, y }, time: scale.coordinateToTime(x) ?? undefined });
      if (!at) return;
      if (live.tool === "cross") {
        setMeasured(null);
        live.onPickPrice?.(at.price);
      } else if (live.tool === "hline") {
        live.onDraw({ type: "hline", price: at.price });
        live.onToolDone();
      } else if (!live.start) {
        setMeasured(null);
        setCursor(null);
        setStart(at);
      } else if (at.time !== live.start.time || live.tool === "measure") {
        if (live.tool === "trend") live.onDraw({ type: "trend", dataKey: live.dataKey, a: live.start, b: at });
        else setMeasured({ a: live.start, b: at });
        setStart(null);
        live.onToolDone();
      }
    };
    box.addEventListener("pointerdown", onPress);
    box.addEventListener("click", onClick);
    // A finished measurement is pinned to pixels, so moving the view clears it.
    chart.timeScale().subscribeVisibleLogicalRangeChange(() => setMeasured(null));

    chartRef.current = chart;
    volRef.current = vol;
    return () => {
      box.removeEventListener("pointerdown", onPress);
      box.removeEventListener("click", onClick);
      chartRef.current = null;
      mainRef.current = null;
      volRef.current = null;
      framedRef.current = null;
      chart.remove();
    };
  }, []);

  // Leaving a tool half-way drops its first point.
  useEffect(() => { setStart(null); }, [tool, dataKey]);
  useEffect(() => { setMeasured(null); }, [dataKey, type, scaleMode]);

  useEffect(() => {
    const line = token("--line");
    const cross = { color: token("--crosshair"), width: 1, style: 2, labelBackgroundColor: theme === "dark" ? "#424242" : "#1a1a1a" };
    chartRef.current?.applyOptions({
      layout: { background: { color: token("--panel") }, textColor: token("--muted"), fontFamily: "Inter, system-ui, sans-serif", fontSize: 12 },
      grid: { vertLines: { color: token("--grid") }, horzLines: { color: token("--grid") } },
      crosshair: { vertLine: cross, horzLine: cross },
      rightPriceScale: { borderColor: line },
      timeScale: { borderColor: line },
    });
  }, [theme]);

  // Main series: rebuilt when the chart type or theme changes.
  useEffect(() => {
    const chart = chartRef.current;
    const [add, options] = SERIES[type](token("--up-solid"), token("--down-solid"));
    const series = chart[add]({ ...options, priceLineStyle: 1 });
    mainRef.current = series;
    setEpoch((e) => e + 1);
    return () => {
      if (!chartRef.current) return; // the whole chart is already gone
      mainRef.current = null;
      chart.removeSeries(series);
    };
  }, [type, theme]);

  useEffect(() => {
    const chart = chartRef.current;
    const series = mainRef.current;
    if (!chart || !series) return;
    // Wicks are drawn with the *clipped* bounds (plotHigh/plotLow) so one extreme
    // fill cannot flatten every other candle. The legend reads the real values.
    series.setData(
      type === "line" || type === "area"
        ? candles.map((c) => ({ time: c.time, value: c.close }))
        : candles.map((c) => ({ time: c.time, open: c.open, high: c.plotHigh ?? c.high, low: c.plotLow ?? c.low, close: c.close })),
    );
    const precision = last?.close >= 10 ? 2 : 4;
    series.applyOptions({ priceFormat: { type: "price", precision, minMove: 10 ** -precision } });
    const [up, down] = [`${token("--up-solid")}66`, `${token("--down-solid")}66`];
    volRef.current.setData(candles.map((c) => ({ time: c.time, value: c.volume, color: c.close >= c.open ? up : down })));
    chart.applyOptions({ timeScale: { timeVisible: sec < 86400 } });

    const framing = `${dataKey}:${fit}`;
    if (candles.length && framedRef.current !== framing) {
      framedRef.current = framing;
      frame(fit);
    }
  }, [candles, dataKey, fit, sec, type, epoch]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { volRef.current?.applyOptions({ visible: volume }); }, [volume]);
  useEffect(() => { chartRef.current?.priceScale("right").applyOptions({ mode: scaleMode }); }, [scaleMode, epoch]);
  useEffect(() => { chartRef.current?.applyOptions({ crosshair: { mode: magnet ? 1 : 0 } }); }, [magnet]);

  const activeStudies = useMemo(() => {
    const closes = candles.map((c) => c.close);
    return STUDIES.filter((s) => studies.includes(s.key)).map((s) => ({ ...s, values: s.lines(closes) }));
  }, [candles, studies]);

  // Study lines and trend lines are overlay series that never affect autoscale.
  const addOverlay = (options, data) => {
    const series = chartRef.current.addLineSeries({
      lineWidth: 1,
      priceLineVisible: false,
      lastValueVisible: false,
      crosshairMarkerVisible: false,
      ...options,
    });
    series.setData(data);
    return series;
  };
  const dropAll = (list) => { if (chartRef.current) list.forEach((s) => chartRef.current.removeSeries(s)); };

  useEffect(() => {
    const added = activeStudies.flatMap((s) =>
      s.values.map((line) =>
        addOverlay(
          { color: token(s.color) },
          line.flatMap((value, i) => (value == null ? [] : [{ time: candles[i].time, value }])),
        ),
      ),
    );
    return () => dropAll(added);
  }, [activeStudies, theme]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const color = token("--accent");
    const series = mainRef.current;
    if (!series) return undefined;
    const levels = drawings
      .filter((d) => d.type === "hline")
      .map((d) => series.createPriceLine({ price: d.price, color, lineWidth: 1, lineStyle: 0, axisLabelVisible: true, title: "" }));
    // A trend line is anchored to two bars, so it belongs to the interval it was
    // drawn on.
    const trends = drawings
      .filter((d) => d.type === "trend" && d.dataKey === dataKey)
      .map((d) =>
        addOverlay(
          { color, lineWidth: 2, autoscaleInfoProvider: () => null },
          [d.a, d.b].sort((a, b) => a.time - b.time).map((p) => ({ time: p.time, value: p.price })),
        ),
      );
    return () => {
      if (mainRef.current === series) levels.forEach((l) => series.removePriceLine(l));
      dropAll(trends);
    };
  }, [drawings, dataKey, epoch]); // eslint-disable-line react-hooks/exhaustive-deps

  useImperativeHandle(ref, () => ({
    zoom(factor) {
      const scale = chartRef.current?.timeScale();
      const range = scale?.getVisibleLogicalRange();
      if (range) scale.setVisibleLogicalRange({ from: range.to - (range.to - range.from) * factor, to: range.to });
    },
    reset() {
      chartRef.current?.priceScale("right").applyOptions({ autoScale: true });
      frame(false);
    },
    snapshot: () => chartRef.current?.takeScreenshot(),
  }), []); // eslint-disable-line react-hooks/exhaustive-deps

  /* legend: hovered bar, else the latest one */
  const index = byTime.get(hoverTime) ?? candles.length - 1;
  const bar = candles[index];
  const prev = candles[index - 1]?.close ?? bar?.open;
  const move = bar ? bar.close - prev : 0;
  const tone = bar && bar.close >= bar.open ? "up" : "down";

  /* two-point overlay: live while drawing, frozen once measured */
  const span = start && cursor ? { a: start, b: cursor } : measured;
  const toXY = (p) => ({
    x: chartRef.current?.timeScale().timeToCoordinate(p.time),
    y: mainRef.current?.priceToCoordinate(p.price),
  });
  const [p1, p2] = span ? [toXY(span.a), toXY(span.b)] : [];
  const spanReady = span && [p1.x, p1.y, p2.x, p2.y].every((v) => v != null);
  const isMeasure = measured || tool === "measure";
  const delta = span ? span.b.price - span.a.price : 0;
  const hint = HINTS[tool]?.[start ? 1 : 0];

  return (
    <div className={`chart-pane ${tool !== "cross" ? "drawing" : ""}`}>
      <div ref={boxRef} className="chart-canvas" />

      {spanReady && (
        <svg className="chart-overlay" aria-hidden="true">
          {isMeasure ? (
            <rect
              className={delta >= 0 ? "up" : "down"}
              x={Math.min(p1.x, p2.x)} y={Math.min(p1.y, p2.y)}
              width={Math.abs(p2.x - p1.x)} height={Math.abs(p2.y - p1.y)}
            />
          ) : (
            <line x1={p1.x} y1={p1.y} x2={p2.x} y2={p2.y} />
          )}
        </svg>
      )}
      {spanReady && isMeasure && (
        <div className={`measure-tip ${delta >= 0 ? "up" : "down"}`} style={{ left: (p1.x + p2.x) / 2, top: Math.min(p1.y, p2.y) }}>
          {signed(delta, fmtPx(Math.abs(delta)))} ({signed(delta, Math.abs((delta / span.a.price) * 100).toFixed(2))}%)
          <span>{Math.abs((byTime.get(span.b.time) ?? 0) - (byTime.get(span.a.time) ?? 0))} bars</span>
        </div>
      )}

      <div className="chart-legend">
        <div className="legend-row">
          <b>XLM / USDC</b>
          <span className="legend-iv">{label} · Stellar DEX</span>
          {bar && (
            <span className="ohlc">
              {[["O", bar.open], ["H", bar.high], ["L", bar.low], ["C", bar.close]].map(([k, v]) => (
                <span key={k}>{k}<em className={tone}>{fmtPx(v)}</em></span>
              ))}
              <em className={move >= 0 ? "up" : "down"}>
                {signed(move, fmtPx(Math.abs(move)))} ({signed(move, Math.abs(prev > 0 ? (move / prev) * 100 : 0).toFixed(2))}%)
              </em>
              {bar.wickTrimmed > 0 && (
                <span className="mr-tag" title={`Real high/low: ${fmtPx(bar.high)} / ${fmtPx(bar.low)}. ${bar.wickTrimmed} extreme print(s) clipped from the drawn wick only.`}>
                  wick clipped
                </span>
              )}
            </span>
          )}
        </div>
        {children}
        {volume && bar && (
          <div className="legend-row study">Vol <em className={tone}>{fmtNum(bar.volume || 0, bar.volume >= 1 ? 0 : 4)}</em> XLM</div>
        )}
        {activeStudies.map((s) => (
          <div className="legend-row study" key={s.key}>
            {s.label}
            {s.values.map((line, i) => (
              <em key={i} style={{ color: `var(${s.color})` }}>{line[index] == null ? "—" : fmtPx(line[index])}</em>
            ))}
          </div>
        ))}
        {hint && <div className="legend-hint">{hint}</div>}
      </div>
    </div>
  );
});

export default CandleChart;

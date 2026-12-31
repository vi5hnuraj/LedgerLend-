import AssetIcon from "../AssetIcon.jsx";
import Icon from "../icons.jsx";
import Menu from "../Menu.jsx";
import { STUDIES } from "./indicators.js";
import { INTERVALS } from "./intervals.js";

const CHART_TYPES = [
  { key: "candles", label: "Candles" },
  { key: "hollow", label: "Hollow candles" },
  { key: "bars", label: "Bars" },
  { key: "line", label: "Line" },
  { key: "area", label: "Area" },
];

// Top toolbar: symbol, bar size, chart type, indicators — then page tools.
export function ChartToolbar({ interval, onInterval, type, onType, studies, volume, onStudy, live, onSearch, onSnapshot, fullscreen, onFullscreen }) {
  const activeCount = studies.length + Number(volume);
  return (
    <div className="ws-top" role="toolbar" aria-label="Chart toolbar">
      <button className="tool-btn symbol" onClick={onSearch} title="Symbol search">
        <AssetIcon sym="XLM" size={20} />
        <b>XLMUSDC</b>
        <Icon name="search" size={16} />
      </button>
      <i className="sep" />
      <div className="ws-intervals">
        {INTERVALS.map((i) => (
          <button key={i.key} className={`tool-btn ${interval === i.key ? "on" : ""}`} aria-pressed={interval === i.key} onClick={() => onInterval(i.key)}>
            {i.label}
          </button>
        ))}
      </div>
      <i className="sep" />
      <Menu className="tool-btn" label="Chart type" trigger={<><Icon name={type} /><Icon name="chevron" size={12} /></>}>
        {(close) =>
          CHART_TYPES.map((t) => (
            <button key={t.key} className={type === t.key ? "on" : ""} onClick={() => { onType(t.key); close(); }}>
              <Icon name={t.key} /> {t.label}
            </button>
          ))
        }
      </Menu>
      <Menu
        className="tool-btn"
        label="Indicators"
        trigger={<><Icon name="indicators" /><span className="tool-text">Indicators</span>{activeCount > 0 && <span className="count">{activeCount}</span>}</>}
      >
        {() =>
          [{ key: "volume", name: "Volume" }, ...STUDIES].map((s) => {
            const on = s.key === "volume" ? volume : studies.includes(s.key);
            return (
              <button key={s.key} role="menuitemcheckbox" aria-checked={on} onClick={() => onStudy(s.key)}>
                {s.name} {on && <Icon name="check" size={16} className="end" />}
              </button>
            );
          })
        }
      </Menu>
      <span className={`ws-live ${live ? "" : "stale"}`} title={live ? "Live Stellar DEX data" : "Reconnecting to the Stellar DEX feed"}>
        <i className="dot" /> <span className="tool-text">{live ? "Live" : "Reconnecting"}</span>
      </span>
      <button className="tool-btn" onClick={onSnapshot} aria-label="Save chart image" title="Save chart image"><Icon name="camera" /></button>
      <button className="tool-btn" onClick={onFullscreen} aria-label={fullscreen ? "Exit fullscreen" : "Fullscreen"} title={fullscreen ? "Exit fullscreen" : "Fullscreen"}>
        <Icon name={fullscreen ? "shrink" : "fullscreen"} />
      </button>
    </div>
  );
}

const DRAW_TOOLS = [
  { key: "cross", label: "Cursor" },
  { key: "trend", label: "Trend line" },
  { key: "hline", label: "Horizontal line" },
  { key: "measure", label: "Measure" },
];

// Left toolbar: drawing tools, then view controls, then drawing management.
export function DrawingTools({ tool, onTool, magnet, onMagnet, onZoom, onReset, drawingCount, hidden, onHide, onClear }) {
  const button = (icon, label, onClick, extra = {}) => (
    <button key={icon} className={`tool-btn ${extra.on ? "on" : ""}`} aria-label={label} title={label} aria-pressed={extra.on} disabled={extra.disabled} onClick={onClick}>
      <Icon name={icon} size={22} />
    </button>
  );
  return (
    <div className="ws-tools" role="toolbar" aria-label="Drawing tools" aria-orientation="vertical">
      {DRAW_TOOLS.map((t) => button(t.key, t.label, () => onTool(t.key), { on: tool === t.key }))}
      <i className="sep" />
      {button("magnet", "Magnet: snap to open, high, low or close", onMagnet, { on: magnet })}
      {button("zoomIn", "Zoom in", () => onZoom(0.7))}
      {button("zoomOut", "Zoom out", () => onZoom(1.4))}
      {button("reset", "Reset chart view", onReset)}
      <i className="sep" />
      {button(hidden ? "eyeOff" : "eye", hidden ? "Show drawings" : "Hide drawings", onHide, { on: hidden, disabled: !drawingCount })}
      {button("trash", "Remove drawings", onClear, { disabled: !drawingCount })}
    </div>
  );
}

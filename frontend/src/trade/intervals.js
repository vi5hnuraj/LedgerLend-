// Bar sizes the backend can build, and the span each one covers when the whole
// history is in view. The range buttons under the chart are those spans.
export const INTERVALS = [
  { key: "5m", sec: 300, label: "5m", limit: 288, range: "1D" },
  { key: "15m", sec: 900, label: "15m", limit: 192, range: "2D" },
  { key: "1h", sec: 3600, label: "1H", limit: 168, range: "1W" },
  { key: "4h", sec: 14400, label: "4H", limit: 90, range: "2W" },
  { key: "1d", sec: 86400, label: "1D", limit: 90, range: "3M" },
  { key: "1w", sec: 604800, label: "1W", limit: 52, range: "1Y" },
  { key: "1m", sec: 2592000, label: "1M", limit: 24, range: "2Y" },
];

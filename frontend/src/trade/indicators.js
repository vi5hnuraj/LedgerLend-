// Chart studies over closing prices. Each returns one value per input, with
// null until enough bars exist for the period.

export function sma(values, period) {
  let sum = 0;
  return values.map((v, i) => {
    sum += v;
    if (i >= period) sum -= values[i - period];
    return i >= period - 1 ? sum / period : null;
  });
}

// Seeded with the simple average of the first `period` values.
export function ema(values, period) {
  const k = 2 / (period + 1);
  const seed = sma(values, period);
  let prev = null;
  return values.map((v, i) => {
    if (i < period - 1) return null;
    prev = prev == null ? seed[i] : v * k + prev * (1 - k);
    return prev;
  });
}

export function bollinger(values, period = 20, width = 2) {
  const mid = sma(values, period);
  const band = values.map((_, i) => {
    if (mid[i] == null) return null;
    let variance = 0;
    for (let j = i - period + 1; j <= i; j += 1) variance += (values[j] - mid[i]) ** 2;
    return width * Math.sqrt(variance / period);
  });
  return {
    upper: mid.map((m, i) => (m == null ? null : m + band[i])),
    lower: mid.map((m, i) => (m == null ? null : m - band[i])),
  };
}

// The studies offered in the Indicators menu. `lines` maps closes to plotted
// series; `color` is a token from styles/tokens.css.
export const STUDIES = [
  { key: "ma20", label: "MA 20", name: "Moving average (20)", color: "--study-1", lines: (c) => [sma(c, 20)] },
  { key: "ema50", label: "EMA 50", name: "Exponential moving average (50)", color: "--study-2", lines: (c) => [ema(c, 50)] },
  {
    key: "bb20",
    label: "BB 20 2",
    name: "Bollinger Bands (20, 2)",
    color: "--study-3",
    lines: (c) => { const b = bollinger(c, 20, 2); return [b.upper, b.lower]; },
  },
];

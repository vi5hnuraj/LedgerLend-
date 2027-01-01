export const fmtNum = (value, dp = 2) => {
  if (value == null || value === "" || Number.isNaN(Number(value))) return "—";
  return Number(value).toLocaleString("en-US", {
    minimumFractionDigits: dp,
    maximumFractionDigits: dp,
  });
};

export const fmtUsd = (value, dp = 2) => {
  if (value == null || value === "" || Number.isNaN(Number(value))) return "—";
  const n = Number(value);
  return `${n < 0 ? "-" : ""}$${Math.abs(n).toLocaleString("en-US", {
    minimumFractionDigits: dp,
    maximumFractionDigits: dp,
  })}`;
};

export const fmtToken = (value, dp = 4) => fmtNum(value, dp);

// A quote's price the way the rest of the app shows it: USDC for one XLM.
export const usdcPerXlm = (quote) => (quote.payAsset === "XLM" ? quote.rate : 1 / quote.rate);

export const fmtPct = (value, dp = 2) => {
  if (value == null || Number.isNaN(Number(value))) return "—";
  return `${Number(value).toFixed(dp)}%`;
};

export const fmtCompact = (value) => {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  if (Math.abs(n) >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(2)}M`;
  if (Math.abs(n) >= 1e3) return `$${(n / 1e3).toFixed(2)}K`;
  return `$${n.toFixed(2)}`;
};

// Health factor is a plain ratio (1.0 = liquidation threshold). null = no debt.
export const fmtHealth = (hf) => {
  if (hf == null) return "∞";
  if (hf > 1e9) return "∞";
  return Number(hf).toFixed(2);
};

export const healthClass = (hf) => {
  if (hf == null) return "good";
  if (hf < 1) return "bad";
  if (hf < 1.1) return "warn";
  return "good";
};

export const short = (addr) => (addr ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : "—");

export const shortHash = (h) => (h ? `${h.slice(0, 10)}…${h.slice(-6)}` : "—");

export const timeAgo = (ms) => {
  if (!ms) return "";
  const s = Math.floor((Date.now() - ms) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
};

export const fmtDate = (ms) =>
  ms
    ? new Date(ms).toLocaleString("en-US", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
    : "—";

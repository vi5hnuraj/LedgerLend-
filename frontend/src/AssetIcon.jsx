import { MARKET_LOGOS } from "./markets.js";

// Logos that are already a filled disc; the rest are glyphs and need a margin.
const DISCS = new Set(["XLM", "USDC", "EURC", "AQUA", "USTRY"]);

// Round token mark. Assets without a supplied logo fall back to their initial.
export default function AssetIcon({ sym, size = 24 }) {
  const logo = MARKET_LOGOS[sym];
  return (
    <span className="asset-icon" aria-hidden="true" style={{ width: size, height: size, fontSize: size * 0.45 }}>
      {logo ? <img src={logo} alt="" className={DISCS.has(sym) ? undefined : "inset"} loading="lazy" decoding="async" /> : (sym || "?").slice(0, 1)}
    </span>
  );
}

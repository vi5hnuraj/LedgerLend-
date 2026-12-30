import { ASSETS } from "./config.js";
import { MARKET_LOGOS } from "./markets.js";

// Token marks for the supported Stellar assets (XLM and USDC).
// Falls back to the market logo when available, otherwise the traditional disc.
export default function AssetIcon({ sym, size = 24 }) {
  const logoSrc = MARKET_LOGOS[sym];
  const hasLogo = !!logoSrc;
  const asset = ASSETS[sym];
  const color = asset?.color || "#a78bfa";
  const label = sym === "XLM" ? "✦" : sym === "USDC" ? "$" : (sym || "?").slice(0, 1);
  const displayLabel = hasLogo ? null : label;
  return (
    <span
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        borderRadius: hasLogo ? 0 : "50%",
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        background: hasLogo ? "transparent" : asset?.bg || "rgba(167,139,250,.15)",
        color: hasLogo ? "currentColor" : color,
        border: hasLogo ? "none" : `1px solid ${color}55`,
        fontWeight: 800,
        fontSize: hasLogo ? Math.max(8, size * 0.4) : Math.max(10, size * 0.5),
        flexShrink: 0,
        lineHeight: 1,
      }}
    >
      {hasLogo ? (
        <img
          src={logoSrc}
          alt=""
          width={size}
          height={size}
          loading="lazy"
          decoding="async"
          style={{ objectFit: "contain", width: "100%", height: "100%" }}
        />
      ) : (
        <span>{displayLabel}</span>
      )}
    </span>
  );
}

export const API = import.meta.env.VITE_API_URL || "http://localhost:8787";

export const ASSETS = {
  XLM: {
    symbol: "XLM",
    name: "Stellar Lumens",
    decimals: 7,
    color: "#38bdf8",
    bg: "rgba(56,189,248,.15)",
  },
  USDC: {
    symbol: "USDC",
    name: "USD Coin (Circle testnet)",
    decimals: 7,
    color: "#34d399",
    bg: "rgba(52,211,153,.15)",
  },
};

export const ASSET_SYMBOLS = ["XLM", "USDC"];

export const EXPLORER = "https://stellar.expert/explorer/testnet";

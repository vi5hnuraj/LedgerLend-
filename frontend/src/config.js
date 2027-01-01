// An empty VITE_API_URL means the API is served from the same address as the page.
export const API = import.meta.env.VITE_API_URL ?? "http://localhost:8787";

export const ASSETS = {
  XLM: {
    symbol: "XLM",
    name: "Stellar Lumens",
    decimals: 7,
  },
  USDC: {
    symbol: "USDC",
    name: "USD Coin (Circle testnet)",
    decimals: 7,
  },
};

export const ASSET_SYMBOLS = ["XLM", "USDC"];

export const EXPLORER = "https://stellar.expert/explorer/testnet";

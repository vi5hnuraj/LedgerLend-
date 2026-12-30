// Market marks + the grouped market list shown on the Lending Markets table.
//
// The logos are the supplied brand marks, served from /public/markets.
//
// Honesty rules: only XLM and USDC exist on chain today. Every symbol that is
// not in config.js ASSETS is a proposal — no contract, no trustline, no
// liquidity and no price — so the lending table renders "—" for all of its
// numbers and keeps its controls disabled. Nothing here may produce an APR, a
// price or a balance.

export const MARKET_LOGOS = {
  XLM: "/markets/xlm.png",
  USDC: "/markets/usdc.png",
  EURC: "/markets/eurc.png",
  AQUA: "/markets/aqua.png",
  USDY: "/markets/usdy.png",
  CETES: "/markets/cetes.png",
  USTRY: "/markets/ustry.png",
  AAPL: "/markets/aapl.png",
  TSLA: "/markets/tsla.png",
  NVDA: "/markets/nvda.png",
};

// Table order, grouped by asset category (live and proposed side by side).
export const MARKET_GROUPS = [
  { key: "stablecoins", label: "Stablecoins", symbols: ["USDC", "EURC"] },
  { key: "crypto", label: "Crypto", symbols: ["XLM", "AQUA"] },
  { key: "rwa", label: "Tokenized assets", symbols: ["USDY", "CETES", "USTRY"] },
  { key: "stocks", label: "Tokenized stocks", symbols: ["AAPL", "TSLA", "NVDA"] },
];

// Display names for the symbols that have no live config entry.
export const PLANNED_MARKETS = [
  { sym: "EURC", name: "Euro Coin" },
  { sym: "AQUA", name: "Aquarius" },
  { sym: "USDY", name: "US Dollar Yield" },
  { sym: "CETES", name: "Mexican Treasury" },
  { sym: "USTRY", name: "US Treasury Yield" },
  { sym: "AAPL", name: "Apple" },
  { sym: "TSLA", name: "Tesla" },
  { sym: "NVDA", name: "NVIDIA" },
];

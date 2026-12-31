import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import AssetIcon from "./AssetIcon.jsx";
import Icon from "./icons.jsx";
import { ASSETS } from "./config.js";
import { MARKET_GROUPS, PLANNED_MARKETS } from "./markets.js";

// Everything that can be opened, live entries first. Planned markets are listed
// for visibility only: they have no contract and no price, so they stay disabled.
const ENTRIES = [
  { key: "pair", icon: "XLM", sym: "XLM/USDC", name: "Stellar Lumens / USD Coin", venue: "Stellar DEX", group: "crypto", to: "/trade" },
  ...MARKET_GROUPS.flatMap((g) =>
    g.symbols.map((sym) => {
      const live = Boolean(ASSETS[sym]);
      return {
        key: sym,
        icon: sym,
        sym,
        name: ASSETS[sym]?.name ?? PLANNED_MARKETS.find((m) => m.sym === sym)?.name ?? sym,
        venue: live ? "Lending market" : "Planned",
        group: g.key,
        to: live ? `/lend/${sym.toLowerCase()}` : null,
      };
    }),
  ),
].sort((a, b) => Number(Boolean(b.to)) - Number(Boolean(a.to)));

export default function SymbolSearch({ onClose }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("all");
  const [cursor, setCursor] = useState(0);
  const inputRef = useRef(null);

  useEffect(() => { inputRef.current?.focus(); }, []);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return ENTRIES.filter(
      (e) =>
        (group === "all" || e.group === group) &&
        (!q || e.sym.toLowerCase().includes(q) || e.name.toLowerCase().includes(q)),
    );
  }, [query, group]);
  const openable = shown.filter((e) => e.to);
  const current = openable[Math.min(cursor, openable.length - 1)];

  const open = (entry) => {
    if (!entry?.to) return;
    navigate(entry.to);
    onClose();
  };

  const onKeyDown = (e) => {
    if (e.key === "Escape") onClose();
    else if (e.key === "Enter") open(current);
    else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setCursor((c) => Math.max(0, Math.min(openable.length - 1, c + step)));
    }
  };

  const chips = [{ key: "all", label: "All" }, ...MARKET_GROUPS];

  return (
    <div className="modal-overlay top" onMouseDown={onClose}>
      <div
        className="search-card"
        role="dialog"
        aria-modal="true"
        aria-label="Symbol search"
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={onKeyDown}
      >
        <div className="modal-head">
          <h3>Symbol search</h3>
          <button className="icon-btn" aria-label="Close search" onClick={onClose}><Icon name="close" /></button>
        </div>
        <label className="search-field">
          <Icon name="search" />
          <input
            ref={inputRef}
            value={query}
            placeholder="Search markets"
            onChange={(e) => { setQuery(e.target.value); setCursor(0); }}
          />
        </label>
        <div className="search-chips">
          {chips.map((c) => (
            <button key={c.key} className={`chip-btn ${group === c.key ? "on" : ""}`} onClick={() => { setGroup(c.key); setCursor(0); }}>
              {c.label}
            </button>
          ))}
        </div>
        <div className="search-list">
          {shown.map((e) => (
            <button
              key={e.key}
              className={`search-row ${e === current ? "on" : ""}`}
              disabled={!e.to}
              onClick={() => open(e)}
            >
              <AssetIcon sym={e.icon} size={26} />
              <b>{e.sym}</b>
              <span className="name">{e.name}</span>
              <span className={`mr-tag ${e.to ? "collateral" : "planned"}`}>{e.venue}</span>
            </button>
          ))}
          {!shown.length && <div className="empty">No market matches “{query}”.</div>}
        </div>
      </div>
    </div>
  );
}

import { useEffect, useState } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { ASSETS, ASSET_SYMBOLS } from "./config.js";
import { fund } from "./api.js";
import { executeAction } from "./tx.js";
import { fmtNum, fmtUsd, fmtToken, fmtPct } from "./format.js";
import AssetIcon from "./AssetIcon.jsx";
import { MARKET_LOGOS, MARKET_GROUPS, PLANNED_MARKETS } from "./markets.js";

// The lending table shows the supplied brand mark when we have one; anything
// without a mark falls back to the generated AssetIcon disc.
function MarketLogo({ sym, size = 40 }) {
  const src = MARKET_LOGOS[sym];
  if (!src) return <AssetIcon sym={sym} size={size} />;
  return (
    <span className="lp-logo" style={{ width: size, height: size }}>
      <img src={src} alt="" loading="lazy" decoding="async" />
    </span>
  );
}

export default function Lend({ wallet, markets, account, config, onToast, refresh }) {
  const { sym: urlSym } = useParams();
  const navigate = useNavigate();
  const detailSym = urlSym && ASSET_SYMBOLS.includes(urlSym.toUpperCase()) ? urlSym.toUpperCase() : null;

  const [selected, setSelected] = useState("XLM");
  const [tab, setTab] = useState("supply");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [search, setSearch] = useState("");

  useEffect(() => {
    if (detailSym) {
      setSelected(detailSym);
      setTab("supply");
      setAmount("");
      setPickerOpen(false);
    }
  }, [detailSym]);

  const price = markets?.price;
  const xlmPrice = Number(price?.price || 0);
  const reserves = markets?.reserves || [];
  const totals = markets?.totals || {};
  const xlmReserve = reserves.find((r) => r.symbol === "XLM");
  const usdcReserve = reserves.find((r) => r.symbol === "USDC");
  const connected = Boolean(account);

  const isDebtTab = tab === "borrow" || tab === "repay";
  const activeSym = isDebtTab ? "USDC" : selected;
  const activeAsset = ASSETS[activeSym];
  const activeReserve = reserves.find((r) => r.symbol === activeSym);
  const collOn = account?.collateral?.[activeSym] ?? false;
  // Only two markets are live. XLM is valued by LedgerVM's proof-verified TWAP;
  // USDC by a protected $1 peg reference. Planned markets have no price source
  // at all, so this returns null — fmtUsd renders that as "—" instead of a
  // number nothing has verified.
  const tokenPrice = (s) => (s === "XLM" ? xlmPrice : s === "USDC" ? 1 : null);

  const maxFor = (s) => {
    if (!account) return 0;
    if (tab === "supply") return Number(account.wallet[s] ?? 0);
    if (tab === "withdraw") return Number(account.supplied[s] ?? 0);
    if (tab === "borrow") return Number(account.borrowPower ?? 0);
    if (tab === "repay") return Math.min(Number(account.debtUsd ?? 0), Number(account.wallet.USDC ?? 0));
    return 0;
  };
  const max = maxFor(activeSym);
  const pct = (p) => setAmount(String(Math.floor(((max * p) / 100) * 1e7) / 1e7));
  const amountUsd = (Number(amount) || 0) * tokenPrice(activeSym);

  const run = async (key, fn, okMsg) => {
    if (!wallet.account) { onToast?.({ kind: "err", msg: "Connect a Stellar wallet first" }); return; }
    setBusy(key);
    try {
      const res = await fn(wallet.account);
      if (!res.ok) throw new Error(res.error || "Action failed");
      onToast?.({ kind: "ok", msg: okMsg(res) });
      setAmount("");
      refresh();
    } catch (e) {
      onToast?.({ kind: "err", msg: e.message });
    } finally {
      setBusy(null);
    }
  };

  const doSupply = () =>
    run("supply", (u) => executeAction({ user: u, mode: wallet.mode || "freighter", walletId: wallet.walletId, action: "supply", asset: activeSym, amount }), (r) => `Supplied ${amount} ${activeSym} ✓`);
  const doWithdraw = () =>
    run("withdraw", (u) => executeAction({ user: u, mode: wallet.mode || "freighter", walletId: wallet.walletId, action: "withdraw", asset: activeSym, amount }), (r) => `Withdrew ${amount} ${activeSym} ✓`);
  const doBorrow = () =>
    run("borrow", (u) => executeAction({ user: u, mode: wallet.mode || "freighter", walletId: wallet.walletId, action: "borrow", amount }), (r) => `Borrowed ${amount} USDC ✓`);
  const doRepay = () =>
    run("repay", (u) => executeAction({ user: u, mode: wallet.mode || "freighter", walletId: wallet.walletId, action: "repay", amount }), (r) => `Repaid ${amount} USDC ✓`);
  const doFaucet = async () => {
    if (!wallet.account) { onToast?.({ kind: "err", msg: "Connect a Stellar wallet first" }); return; }
    setBusy("faucet");
    try {
      const r = await fund(wallet.account);
      onToast?.({
        kind: "ok",
        msg: r.ok ? "Funded with real testnet XLM (Friendbot) ✓" : "Already funded or unavailable",
      });
    } catch (e) {
      onToast?.({ kind: "err", msg: e.message || "Action failed" });
    } finally {
      setBusy(null);
    }
  };
  const doTrustline = () =>
    run("trustline", (u) => executeAction({ user: u, mode: wallet.mode || "freighter", walletId: wallet.walletId, action: "trustline" }), (r) => "Enabled USDC trustline ✓");
  const toggleCollateral = (asset, enabled) =>
    run("collateral", (u) => executeAction({ user: u, mode: wallet.mode || "freighter", walletId: wallet.walletId, action: "collateral", asset, enabled }), (r) => `${enabled ? "Enabled" : "Disabled"} ${asset} as collateral ✓`);

  const tabs = [
    { key: "supply", label: "Supply" },
    { key: "withdraw", label: "Withdraw" },
    { key: "borrow", label: "Borrow" },
    { key: "repay", label: "Repay" },
  ];

  const actionPanel = (
    <div className="action-panel">
      <div className="ap-tabs">
        {tabs.map((t) => (
          <button
            key={t.key}
            className={`ap-tab ${tab === t.key ? "active" : ""}`}
            onClick={() => { setTab(t.key); setAmount(""); }}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div className="ap-body">
        {/* Asset selector */}
        <div className="ap-picker-wrap">
          <div className="ap-asset-select">
            <div className="ap-asset-left">
              <AssetIcon sym={activeSym} size={36} />
              <div>
                <div className="ap-asset-sym">{activeSym}</div>
                <div className="ap-asset-meta">
                  {activeSym === "XLM"
                    ? `Collateral · LTV ${activeReserve?.ltvPct ?? 65}% · priced by LedgerVM`
                    : "USD Coin · $1 peg · borrowable"}
                </div>
              </div>
            </div>
            <button
              type="button"
              className="ap-change-btn"
              disabled={isDebtTab}
              onClick={() => setPickerOpen((o) => !o)}
              title={isDebtTab ? "Loans are borrowed and repaid in USDC" : "Change asset"}
            >
              Change ▾
            </button>
          </div>
          {pickerOpen && !isDebtTab && (
            <div className="ap-picker-menu">
              {ASSET_SYMBOLS.map((s) => {
                const r = reserves.find((x) => x.symbol === s);
                return (
                  <button
                    key={s}
                    className={`ap-picker-item ${selected === s ? "active" : ""}`}
                    onClick={() => { setSelected(s); setTab("supply"); setAmount(""); setPickerOpen(false); }}
                  >
                    <AssetIcon sym={s} size={24} />
                    <span>{s}</span>
                    {r && <span className="ap-picker-ltv">LTV {r.ltvPct}%</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* Amount */}
        <div className="ap-amount-wrap">
          <div className="ap-amount-label">
            {tab === "supply" ? "Amount to supply" : tab === "withdraw" ? "Amount to withdraw" : tab === "borrow" ? "Amount to borrow" : "Amount to repay"}
          </div>
          <div className="ap-amount-box">
            <input
              type="number" min="0" step="any" placeholder="0.0"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
            />
            <span className="ap-amount-sym">{activeSym}</span>
          </div>
          <div className="ap-amount-sub">
            <span>
              Available: {fmtToken(max, 4)} {activeSym}
              {tab === "repay" ? " (min of debt and wallet)" : ""}
              {activeSym === "XLM" && tab !== "repay" ? ` (${fmtUsd(max * xlmPrice)})` : ""}
            </span>
            <button type="button" className="ap-max-btn" onClick={() => pct(100)}>MAX</button>
          </div>
        </div>

        {/* Collateral toggle */}
        {(tab === "supply" || tab === "withdraw") && (
          <div className="coll-card">
            <div>
              <div className="coll-title">Use {activeSym} as collateral</div>
              <div className="coll-desc">
                {activeSym === "XLM"
                  ? "Borrow USDC against your supplied XLM"
                  : "Borrow USDC against your supplied USDC"}
              </div>
            </div>
            <button
              type="button"
              className={`switch ${collOn ? "on" : ""}`}
              role="switch"
              aria-checked={collOn}
              disabled={!connected || busy === "collateral"}
              onClick={() => toggleCollateral(activeSym, !collOn)}
            >
              <span className="knob" />
            </button>
          </div>
        )}

        {/* Quick percents */}
        <div className="ap-pct-row">
          {[25, 50, 75, 100].map((p) => (
            <button key={p} onClick={() => pct(p)}>{p === 100 ? "Max" : `${p}%`}</button>
          ))}
        </div>

        {/* Summary */}
        <div className="ap-summary">
          <div className="ap-sum-row">
            <span className="k">Collateral value</span>
            <span className="v">{connected ? fmtUsd(account.collateralValueUsd) : "—"}</span>
          </div>
          <div className="ap-sum-row">
            <span className="k">Borrowing power used</span>
            <span className="v">
              {connected ? `${fmtUsd(account.debtUsd)} / ${fmtUsd(account.debtUsd + account.borrowPowerUsd)}` : "—"}
            </span>
          </div>
          <div className="ap-sum-row">
            <span className="k">Health factor</span>
            <span className="v">{connected ? (account.healthFactor == null ? "∞" : Number(account.healthFactor).toFixed(2)) : "—"}</span>
          </div>
          <div className="ap-sum-row highlight">
            <span className="k">{tab === "borrow" ? "Available to borrow" : "Remaining borrowing power"}</span>
            <span className="v green">{connected ? fmtUsd(account.borrowPowerUsd) : "—"}</span>
          </div>
        </div>

        {/* Rates */}
        <div className="ap-apy-row">
          <span>Supply APY <strong>{activeSym === "USDC" ? fmtPct(usdcReserve?.supplyApy ?? 0) : "Collateral only"}</strong></span>
          <span>Borrow APY <strong>{isDebtTab || activeSym === "USDC" ? fmtPct(usdcReserve?.borrowApy ?? 0) : "—"}</strong></span>
        </div>

        {/* CTA */}
        {!wallet.account ? (
          <button className="ap-cta" onClick={wallet.connect}>Connect Stellar Wallet</button>
        ) : tab === "supply" ? (
          <button className="ap-cta" disabled={!!busy || !(Number(amount) > 0)} onClick={doSupply}>
            {busy === "supply" ? "Supplying…" : `Supply ${activeSym}`}
          </button>
        ) : tab === "withdraw" ? (
          <button className="ap-cta" disabled={!!busy || !(Number(amount) > 0)} onClick={doWithdraw}>
            {busy === "withdraw" ? "Withdrawing…" : `Withdraw ${activeSym}`}
          </button>
        ) : tab === "borrow" ? (
          <button className="ap-cta" disabled={!!busy || !(Number(amount) > 0)} onClick={doBorrow}>
            {busy === "borrow" ? "Borrowing…" : "Borrow USDC"}
          </button>
        ) : (
          <button className="ap-cta" disabled={!!busy || !(Number(amount) > 0)} onClick={doRepay}>
            {busy === "repay" ? "Repaying…" : "Repay USDC"}
          </button>
        )}

        {wallet.account && (Number(amount) > 0 || tab === "borrow") && (
          <div className="ap-info-row" style={{ borderTop: "none", paddingTop: 8 }}>
            <span className="k">≈ Value</span>
            <span className="v">{fmtUsd(amountUsd)}</span>
          </div>
        )}

        <div className="ap-note">
          <span className="ap-note-icon">ⓘ</span>{" "}
          {wallet.mode === "demo"
            ? "Demo account signs transactions with a real Stellar testnet keypair. All values come from the pool contract on chain."
            : "Actions are signed with Freighter and settle on Stellar testnet. Values come from the pool contract on chain."}
        </div>

        <div className="divider" />
        <button className="sm" style={{ width: "100%" }} disabled={!!busy} onClick={doFaucet}>
          {busy === "faucet" ? "Funding…" : "Get real testnet XLM (Friendbot)"}
        </button>
        {!account?.usdcTrustline && (
          <button className="sm" style={{ width: "100%", marginTop: 8 }} disabled={!!busy} onClick={doTrustline}>
            {busy === "trustline" ? "Enabling…" : "Enable USDC (Circle testnet)"}
          </button>
        )}
      </div>
    </div>
  );

  // ── Asset detail view ────────────────────────────────────────────────────
  if (detailSym) {
    const asset = ASSETS[detailSym];
    const r = reserves.find((x) => x.symbol === detailSym);
    const px = tokenPrice(detailSym);
    const userSupplied = connected ? Number(account.supplied[detailSym] ?? 0) : 0;
    const userWallet = connected ? Number(account.wallet[detailSym] ?? 0) : 0;
    return (
      <div className="lend-layout" style={{ marginTop: 24 }}>
        <div className="lp-assets-card card">
          <div className="lp-assets-head">
            <div>
              <button className="ad-back" onClick={() => navigate("/lend")}>← All markets</button>
              <div className="lp-assets-title" style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 10 }}>
                <AssetIcon sym={detailSym} size={40} />
                {asset.name} <span className="mr-tag">{detailSym}</span>
              </div>
              <div className="lp-assets-sub">
                {detailSym === "XLM"
                  ? "XLM is collateral-only in the first market. Its price comes from LedgerVM's proof-verified oracle."
                  : "USDC earns interest when supplied and can be borrowed against XLM or USDC collateral."}
              </div>
            </div>
          </div>
          <div className="card-body">
            <div className="pp-grid">
              <div className="pp-stat">
                <div className="k">Oracle price</div>
                <div className="v">{fmtUsd(px, 5)}</div>
                <div className="sub">{detailSym === "XLM" ? "LedgerVM proof-backed TWAP" : "Fixed $1 peg"}</div>
              </div>
              <div className="pp-stat">
                <div className="k">Total supplied</div>
                <div className="v">{fmtToken(r?.totalSupplied ?? 0, 2)} {detailSym}</div>
                <div className="sub">{fmtUsd(r?.totalSuppliedUsd ?? 0)}</div>
              </div>
              <div className="pp-stat">
                <div className="k">Total borrowed</div>
                <div className="v">{fmtToken(r?.totalBorrowed ?? 0, 2)} USDC</div>
                <div className="sub">{detailSym === "XLM" ? "Collateral only" : "Borrow market"}</div>
              </div>
              <div className="pp-stat">
                <div className="k">Supply APY</div>
                <div className="v">{detailSym === "XLM" ? "—" : fmtPct(r?.supplyApy ?? 0)}</div>
                <div className="sub">{detailSym === "XLM" ? "No supply interest" : `Borrow APY ${fmtPct(r?.borrowApy ?? 0)}`}</div>
              </div>
            </div>

            <div className="divider" />
            <div className="pp-grid">
              <div className="pp-stat">
                <div className="k">Max LTV</div>
                <div className="v">{r?.ltvPct ?? 0}%</div>
                <div className="sub">Borrowing limit</div>
              </div>
              <div className="pp-stat">
                <div className="k">Liquidation threshold</div>
                <div className="v">{r?.liqThresholdPct ?? 0}%</div>
                <div className="sub">Health factor reaches 1</div>
              </div>
              <div className="pp-stat">
                <div className="k">Liquidation bonus</div>
                <div className="v">{r?.liqBonusPct ?? 0}%</div>
                <div className="sub">For liquidators</div>
              </div>
              <div className="pp-stat">
                <div className="k">Collateral</div>
                <div className="v">{r?.collateralOnly ? "Collateral only" : "Collateral & borrow"}</div>
                <div className="sub">Isolated risk params</div>
              </div>
            </div>

            <div className="divider" />
            <div className="pp-grid">
              <div className="pp-stat">
                <div className="k">Your supplied</div>
                <div className="v">{fmtToken(userSupplied, 4)} {detailSym}</div>
                <div className="sub">{fmtUsd(userSupplied * px)}</div>
              </div>
              <div className="pp-stat">
                <div className="k">In your wallet</div>
                <div className="v">{fmtToken(userWallet, 4)} {detailSym}</div>
                <div className="sub">{fmtUsd(userWallet * px)}</div>
              </div>
              <div className="pp-stat">
                <div className="k">Collateral enabled</div>
                <div className="v">{connected && account.collateral[detailSym] ? "Yes" : "No"}</div>
                <div className="sub">Toggle in the action panel</div>
              </div>
              <div className="pp-stat">
                <div className="k">Stellar Asset Contract</div>
                <div className="v mono" style={{ fontSize: 12 }}>
                  {config?.contracts?.[detailSym === "XLM" ? "XLM_SAC" : "USDC_SAC"]?.slice(0, 10) ?? "—"}…
                </div>
                <div className="sub">{detailSym === "USDC" ? "Circle testnet USDC" : "Native XLM"}</div>
              </div>
            </div>
          </div>
        </div>
        <div className="lend-side">{actionPanel}</div>
      </div>
    );
  }

  // ── Market list view ─────────────────────────────────────────────────────
  // Grouped by asset category, live and proposed side by side. Only the live
  // two carry numbers or working controls; every planned cell stays "—".
  const q = search.trim().toLowerCase();
  const nameOf = (sym) => ASSETS[sym]?.name ?? PLANNED_MARKETS.find((m) => m.sym === sym)?.name ?? sym;
  const matches = (sym) => !q || sym.toLowerCase().includes(q) || nameOf(sym).toLowerCase().includes(q);
  const rows = MARKET_GROUPS.flatMap((g) => {
    const items = g.symbols.filter(matches);
    if (!items.length) return [];
    return [
      { type: "group", key: g.key, label: g.label, count: items.length },
      ...items.map((sym) => ({ type: "row", sym, live: Boolean(ASSETS[sym]) })),
    ];
  });

  return (
    <div>
      {/* Top stats */}
      <div className="lp-stats">
        <div className="lp-stat-card">
          <div className="lp-stat-body">
            <div className="lp-stat-label">Total Market</div>
            <div className="lp-stat-value">{fmtUsd(totals.totalMarketUsd ?? 0)}</div>
          </div>
        </div>
        <div className="lp-stat-card">
          <div className="lp-stat-body">
            <div className="lp-stat-label">Available Liquidity</div>
            <div className="lp-stat-value orange">{fmtUsd(totals.availableUsd ?? 0)}</div>
            <div className="lp-stat-sub">USDC ready to borrow</div>
          </div>
        </div>
        <div className="lp-stat-card">
          <div className="lp-stat-body">
            <div className="lp-stat-label">Total Borrowed</div>
            <div className="lp-stat-value">{fmtUsd(totals.borrowedUsd ?? 0)}</div>
            <div className="lp-stat-sub">Utilisation {fmtPct(totals.utilisationPct ?? 0)}</div>
          </div>
        </div>
        <div className="lp-stat-card networth">
          <div className="lp-stat-body">
            <div className="lp-stat-label">Net Worth</div>
            <div className="lp-stat-value">{connected ? fmtUsd(account.netWorthUsd) : "—"}</div>
            <div className="lp-stat-subrow">
              {connected ? (
                <>
                  <span>Health Factor <strong>{account.healthFactor == null ? "∞" : Number(account.healthFactor).toFixed(2)}</strong></span>
                  <span>Debt {fmtUsd(account.debtUsd)}</span>
                </>
              ) : (
                <span>Connect wallet to view your account</span>
              )}
            </div>
          </div>
        </div>
      </div>

      <div className="lend-layout">
        {/* Left: markets table */}
        <div className="lp-assets-card card">
          <div className="lp-assets-head">
            <div>
              <div className="lp-assets-title">Lending Markets</div>
              <div className="lp-assets-sub">
                Supply XLM or USDC to earn interest and use them as collateral to borrow USDC. XLM is valued with LedgerVM&apos;s proof-verified price; USDC uses a protected $1 peg.
              </div>
            </div>
            <div className="lp-assets-controls">
              <div className="lp-search">
                <span className="lp-search-icon">⌕</span>
                <input
                  type="text"
                  placeholder="Search assets (XLM, USDC)"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
            </div>
          </div>

          <div className="lp-table">
            <div className="lp-table-head">
              <div>Asset ▾</div>
              <div>Supplied</div>
              <div>Supply APY</div>
              <div>LTV</div>
              <div>Collateral</div>
              <div>Borrow APY</div>
              <div>Actions</div>
            </div>

            {rows.map((item) => {
              if (item.type === "group") {
                return (
                  <div className="lp-group" key={item.key}>
                    {item.label}
                    <em>{item.count} asset{item.count > 1 ? "s" : ""}</em>
                  </div>
                );
              }

              const s = item.sym;

              // Proposed market: listed for visibility, but there is no
              // contract behind it — every figure is "—" and every control
              // stays disabled, so it can never read as a live market.
              if (!item.live) {
                return (
                  <div className="lp-row planned" key={s}>
                    <div className="lp-asset">
                      <MarketLogo sym={s} size={40} />
                      <div>
                        <div className="lp-asset-name">{s}</div>
                        <div className="lp-asset-meta">
                          <span className="mr-tag planned">Planned</span>
                          <span>{nameOf(s)}</span>
                        </div>
                      </div>
                    </div>
                    <div className="lp-cell">
                      <div className="lp-cell-main">—</div>
                      <div className="lp-cell-sub">not live yet</div>
                    </div>
                    <div className="lp-cell"><div className="lp-cell-main">—</div></div>
                    <div className="lp-cell"><div className="lp-cell-main">—</div></div>
                    <div className="lp-cell">
                      <button type="button" className="lp-toggle" disabled title="Planned market">
                        <span className="knob" />
                      </button>
                    </div>
                    <div className="lp-cell"><div className="lp-cell-main">—</div></div>
                    <div className="lp-cell">
                      <button type="button" className="select-asset" disabled title="Planned market">›</button>
                    </div>
                  </div>
                );
              }

              const a = ASSETS[s];
              const r = reserves.find((x) => x.symbol === s);
              const px = tokenPrice(s);
              const userSupplied = connected ? Number(account.supplied[s] ?? 0) : 0;
              const userWallet = connected ? Number(account.wallet[s] ?? 0) : 0;
              const coll = connected ? Boolean(account.collateral[s]) : false;
              return (
                <div
                  key={s}
                  className={`lp-row ${selected === s ? "selected" : ""}`}
                  onClick={() => { setSelected(s); setTab("supply"); setAmount(""); }}
                >
                  <div className="lp-asset">
                    <MarketLogo sym={s} size={40} />
                    <div>
                      <div
                        className="lp-asset-name mr-name-link"
                        onClick={(e) => { e.stopPropagation(); navigate(`/lend/${s.toLowerCase()}`); }}
                      >
                        {s}
                      </div>
                      <div className="lp-asset-meta">
                        <span className="mr-tag collateral">{r?.collateralOnly ? "Collateral only" : "Isolated"}</span>
                        <span>{a.name} · {fmtUsd(px, px > 10 ? 2 : 4)}</span>
                      </div>
                    </div>
                  </div>
                  <div className="lp-cell">
                    <div className="lp-cell-main">{fmtToken(r?.totalSupplied ?? 0, 2)} {s}</div>
                    <div className="lp-cell-sub">
                      {fmtUsd(r?.totalSuppliedUsd ?? 0)}
                      {connected && userSupplied > 0 ? ` · yours ${fmtToken(userSupplied, 2)}` : ""}
                    </div>
                  </div>
                  <div className="lp-cell">
                    <div className="lp-cell-main">{s === "XLM" ? "—" : fmtPct(r?.supplyApy ?? 0)}</div>
                    <div className="lp-cell-sub">{s === "XLM" ? "collateral only" : "variable"}</div>
                  </div>
                  <div className="lp-cell">
                    <div className="lp-cell-main">{r?.ltvPct ?? 0}%</div>
                    <div className="lp-cell-sub">Liq. at {r?.liqThresholdPct ?? 0}%</div>
                  </div>
                  <div className="lp-cell">
                    <button
                      type="button"
                      className={`lp-toggle ${coll ? "on" : ""}`}
                      disabled={!connected || busy === "collateral"}
                      onClick={(e) => { e.stopPropagation(); toggleCollateral(s, !coll); }}
                      title={!connected ? "Connect wallet first" : coll ? "Collateral enabled" : "Enable as collateral"}
                    >
                      <span className="knob" />
                    </button>
                  </div>
                  <div className="lp-cell">
                    <div className="lp-cell-main">{s === "XLM" ? "—" : fmtPct(r?.borrowApy ?? 0)}</div>
                    <div className="lp-cell-sub">
                      {s === "USDC" && connected && Number(account.debtUsd) > 0
                        ? `your debt ${fmtUsd(account.debtUsd)}`
                        : s === "USDC" ? "borrow USDC" : "—"}
                    </div>
                  </div>
                  <div className="lp-cell">
                    <button
                      type="button"
                      className="select-asset"
                      title={s === "XLM" ? "Select XLM" : (connected && userWallet > 0 ? "Supply USDC" : "Select USDC")}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelected(s);
                        setTab(s === "USDC" && Number(account?.debtUsd ?? 0) > 0 ? "repay" : "supply");
                        setAmount("");
                      }}
                    >
                      ›
                    </button>
                  </div>
                </div>
              );
            })}

            {/* Borrow row */}
            <div
              className={`lp-row ${tab === "borrow" || tab === "repay" ? "selected" : ""}`}
              onClick={() => { setTab("borrow"); setAmount(""); }}
            >
              <div className="lp-asset">
                <MarketLogo sym="USDC" size={40} />
                <div>
                  <div className="lp-asset-name mr-name-link" onClick={(e) => { e.stopPropagation(); setTab("borrow"); setAmount(""); }}>
                    Borrow USDC
                  </div>
                  <div className="lp-asset-meta">
                    <span className="mr-tag">Stablecoin</span>
                    <span>Borrowed against XLM or USDC collateral</span>
                  </div>
                </div>
              </div>
              <div className="lp-cell">
                <div className="lp-cell-main">{fmtToken(usdcReserve?.totalBorrowed ?? 0, 2)} USDC</div>
                <div className="lp-cell-sub">{fmtUsd(totals.borrowedUsd ?? 0)} borrowed</div>
              </div>
              <div className="lp-cell"><div className="lp-cell-main">—</div></div>
              <div className="lp-cell"><div className="lp-cell-main">—</div></div>
              <div className="lp-cell"><div className="lp-cell-main">—</div></div>
              <div className="lp-cell">
                <div className="lp-cell-main">{fmtPct(usdcReserve?.borrowApy ?? 0)}</div>
                <div className="lp-cell-sub">variable APR</div>
              </div>
              <div className="lp-cell">
                <button
                  type="button"
                  className="select-asset"
                  title="Borrow USDC"
                  onClick={(e) => { e.stopPropagation(); setTab("borrow"); setAmount(""); }}
                >
                  ›
                </button>
              </div>
            </div>
          </div>

          {/* What the planned rows mean */}
          <div className="card-body" style={{ borderTop: "1px solid var(--line)" }}>
            <div className="flabel">About the planned markets</div>
            <div className="tt-hint" style={{ marginTop: 6 }}>
              XLM and USDC are the only active markets: XLM collateral is valued by LedgerVM&apos;s proof-verified TWAP
              and USDC uses a protected $1 peg reference. EURC, AQUA, USDY, CETES, USTRY, AAPL, TSLA and NVDA are
              planned — they get added once a trusted oracle (LedgerVM or another) can verify their price. Until then
              they have no contract, no trustline, no liquidity and no price, so every figure reads as —.
            </div>
          </div>
        </div>

        {/* Right: action panel */}
        <div className="lend-side">{actionPanel}</div>
      </div>
    </div>
  );
}

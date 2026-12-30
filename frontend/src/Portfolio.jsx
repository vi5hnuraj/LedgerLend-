import { useNavigate } from "react-router-dom";
import { ASSETS } from "./config.js";
import { fmtUsd, fmtToken, fmtHealth, healthClass, short, fmtNum } from "./format.js";
import AssetIcon from "./AssetIcon.jsx";

export default function Portfolio({ wallet, markets, account, onToast }) {
  const navigate = useNavigate();
  const price = markets?.price;
  const xlmPrice = Number(price?.price || 0);
  const reserves = markets?.reserves || [];
  const usdcReserve = reserves.find((r) => r.symbol === "USDC");

  if (!wallet.account) {
    return (
      <div className="about-card">
        <h3>Portfolio</h3>
        <p>
          Connect your Stellar wallet to see your supplied collateral, USDC debt, health factor and liquidation price.
        </p>
        <div style={{ display: "flex", gap: 10 }}>
          <button className="primary" onClick={wallet.connect}>Connect Wallet</button>
          <button className="sm" onClick={wallet.connectDemo}>Try demo account</button>
        </div>
      </div>
    );
  }

  if (!account) {
    return (
      <div className="about-card">
        <h3>Portfolio</h3>
        <p>Loading your position…</p>
      </div>
    );
  }

  const health = account.healthFactor;
  const healthPct = health == null ? 100 : Math.max(0, Math.min(100, ((Number(health) - 1) / 1.5) * 100));
  const suppliedXlm = Number(account.supplied.XLM);
  const suppliedUsdc = Number(account.supplied.USDC);
  const collateralRows = [
    account.collateral.XLM && {
      sym: "XLM", amount: suppliedXlm, value: suppliedXlm * xlmPrice,
      ltv: reserves.find((r) => r.symbol === "XLM")?.ltvPct ?? 65,
    },
    account.collateral.USDC && {
      sym: "USDC", amount: suppliedUsdc, value: suppliedUsdc,
      ltv: reserves.find((r) => r.symbol === "USDC")?.ltvPct ?? 80,
    },
  ].filter(Boolean);

  return (
    <div>
      {/* Overview + Collateral */}
      <div className="po-layout">
        <div className="card po-card">
          <div className="po-head">
            <div className="po-head-icon" style={{ color: "var(--up)" }}>▦</div>
            <div>
              <div className="po-head-title">Overview</div>
              <div className="po-head-sub">Your Stellar lending position at a glance</div>
            </div>
          </div>
          <div className="card-body">
            <div className="po-tiles">
              <div className="po-tile">
                <div className="po-tile-k">Net Worth</div>
                <div className="po-tile-v">{fmtUsd(account.netWorthUsd)}</div>
                <div className="po-tile-s">supplied − debt</div>
              </div>
              <div className="po-tile">
                <div className="po-tile-k">Health Factor</div>
                <div className={`po-tile-v ${healthClass(health)}`}>{fmtHealth(health)}</div>
                <div className="po-bar"><div className="po-bar-fill" style={{ width: `${healthPct}%` }} /></div>
              </div>
              <div className="po-tile">
                <div className="po-tile-k">Collateral Value</div>
                <div className="po-tile-v">{fmtUsd(account.collateralValueUsd)}</div>
                <div className="po-tile-s">XLM priced by LedgerVM</div>
              </div>
              <div className="po-tile">
                <div className="po-tile-k">Borrowed USDC</div>
                <div className="po-tile-v">{fmtToken(account.debt, 2)}</div>
                <div className="po-tile-s">{fmtUsd(account.debtUsd)}</div>
              </div>
              <div className="po-tile">
                <div className="po-tile-k">Borrowing Power</div>
                <div className="po-tile-v">{fmtUsd(account.borrowPowerUsd)}</div>
                <div className="po-tile-s">available to borrow</div>
              </div>
              <div className="po-tile">
                <div className="po-tile-k">XLM / USDC</div>
                <div className="po-tile-v">{fmtUsd(xlmPrice, 4)}</div>
                <div className="po-tile-s">LedgerVM verified price</div>
              </div>
            </div>

            <div className="po-comp-head">
              <span>Portfolio composition</span>
              <span className="po-comp-tag">{wallet.mode === "demo" ? "Demo account" : short(wallet.account)}</span>
            </div>
            <div className="po-comp">
              <div className="po-box supplied">
                <div className="po-box-k"><span className="dot" /> Supplied assets</div>
                <div className="po-box-v">{fmtUsd(account.supplied.XLM_usd + account.supplied.USDC_usd)}</div>
                <div className="po-box-sub">
                  {suppliedXlm > 0 || suppliedUsdc > 0
                    ? [suppliedXlm > 0 ? `${fmtToken(suppliedXlm, 2)} XLM` : null, suppliedUsdc > 0 ? `${fmtToken(suppliedUsdc, 2)} USDC` : null]
                        .filter(Boolean)
                        .join(" · ")
                    : "No supplied assets"}
                </div>
              </div>
              <div className="po-arrow">→</div>
              <div className="po-box borrowed">
                <div className="po-box-k"><span className="dot" /> Borrowed assets</div>
                <div className="po-box-v">{fmtUsd(account.debtUsd)}</div>
                <div className="po-box-sub">{account.debtUsd > 0 ? "USDC debt open" : "Nothing borrowed yet"}</div>
              </div>
            </div>
            <div className="po-foot">
              Supply APY <strong className="mono">{usdcReserve?.supplyApy?.toFixed(2) ?? "0.00"}%</strong> ·
              Borrow APY <strong className="mono">{usdcReserve?.borrowApy?.toFixed(2) ?? "0.00"}%</strong> ·
              interest accrues on USDC every second.
            </div>
          </div>
        </div>

        <div className="po-right">
          <div className="card po-card">
            <div className="po-head">
              <div className="po-head-icon" style={{ color: "var(--accent-2)" }}>⛨</div>
              <div>
                <div className="po-head-title">Collateral</div>
                <div className="po-head-sub">Assets securing your USDC loans</div>
              </div>
            </div>
            <div className="card-body">
              {collateralRows.length === 0 ? (
                <div className="po-empty">
                  <div className="po-empty-t">No collateral enabled</div>
                  <div className="po-empty-s">Supply an asset in Lend and enable it as collateral.</div>
                </div>
              ) : (
                <div className="po-list">
                  {collateralRows.map((c) => (
                    <div className="po-list-row" key={c.sym}>
                      <AssetIcon sym={c.sym} size={22} />
                      <span className="po-list-sym">{c.sym}</span>
                      <span className="po-list-bal mono muted">{fmtToken(c.amount, 2)}</span>
                      <span className="po-list-val mono">{fmtUsd(c.value)}</span>
                      <span className="mr-tag collateral">LTV {c.ltv}%</span>
                    </div>
                  ))}
                </div>
              )}
              <button className="ap-cta supply" style={{ marginTop: 16 }} onClick={() => navigate("/lend")}>
                Manage collateral
              </button>
            </div>
          </div>

          {/* Liquidation monitor */}
          <div className="card po-card">
            <div className="po-head">
              <div className="po-head-icon" style={{ color: "var(--warn)" }}>⚠</div>
              <div>
                <div className="po-head-title">Liquidation risk</div>
                <div className="po-head-sub">Based on the current LedgerVM XLM price</div>
              </div>
            </div>
            <div className="card-body">
              {account.debtUsd > 0 ? (
                <div className="po-list">
                  <div className="po-list-row">
                    <span className="po-dot" style={{ background: account.liquidatable ? "var(--danger, #ef4444)" : "var(--up)" }} />
                    <span className="po-list-sym">Status</span>
                    <span className={`pnl ${account.liquidatable ? "neg" : "pos"}`} style={{ marginLeft: "auto", fontWeight: 700 }}>
                      {account.liquidatable ? "Liquidatable now" : "Safe"}
                    </span>
                  </div>
                  <div className="po-list-row">
                    <span className="po-dot" style={{ background: "var(--warn)" }} />
                    <span className="po-list-sym">Liquidation XLM price</span>
                    <span className="po-list-val mono" style={{ marginLeft: "auto" }}>
                      {account.liquidationXlmPrice != null ? fmtUsd(account.liquidationXlmPrice, 4) : "—"}
                    </span>
                  </div>
                  <div className="po-list-row">
                    <span className="po-dot" style={{ background: "var(--accent-2)" }} />
                    <span className="po-list-sym">Current XLM price</span>
                    <span className="po-list-val mono" style={{ marginLeft: "auto" }}>{fmtUsd(xlmPrice, 4)}</span>
                  </div>
                  <div className="po-list-row">
                    <span className="po-dot" style={{ background: "var(--up)" }} />
                    <span className="po-list-sym">Price buffer</span>
                    <span className="po-list-val mono" style={{ marginLeft: "auto" }}>
                      {account.liquidationXlmPrice != null && xlmPrice > 0
                        ? `${fmtNum(((xlmPrice - account.liquidationXlmPrice) / xlmPrice) * 100, 1)}%`
                        : "—"}
                    </span>
                  </div>
                </div>
              ) : (
                <div className="po-empty-s">No debt. Your health factor is ∞.</div>
              )}
              <div className="tt-hint" style={{ marginTop: 12 }}>
                Liquidators can repay up to your USDC debt and seize collateral worth the repaid value plus a 5% bonus
                when the health factor is below 1.00.
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Deposited + Borrowed */}
      <div className="po-layout">
        <div className="card po-card">
          <div className="po-strip supplied">
            <span className="dot" /> Your Deposited Assets:&nbsp;
            <strong className="mono">{fmtUsd(account.supplied.XLM_usd + account.supplied.USDC_usd)}</strong>
          </div>
          <div className="card-body">
            {suppliedXlm <= 0 && suppliedUsdc <= 0 ? (
              <div className="po-empty-s" style={{ textAlign: "left" }}>
                Nothing deposited yet.{" "}
                <a onClick={() => navigate("/lend")} style={{ cursor: "pointer", textDecoration: "underline" }}>
                  Supply some assets to begin!
                </a>
              </div>
            ) : (
              <div className="po-list">
                {["XLM", "USDC"].map((s) => {
                  const amt = Number(account.supplied[s] ?? 0);
                  if (amt <= 0) return null;
                  return (
                    <div className="po-list-row" key={s}>
                      <AssetIcon sym={s} size={22} />
                      <span className="po-list-sym">{s}</span>
                      <span className="po-list-bal mono muted">{fmtToken(amt, 4)}</span>
                      <span className="po-list-val mono">{fmtUsd(account.supplied[`${s}_usd`])}</span>
                      <span className="mr-tag collateral">{account.collateral[s] ? "Collateral" : "Supplied"}</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="card po-card">
          <div className="po-strip borrowed">
            <span className="dot" /> Your Borrowed Assets:&nbsp;<strong className="mono">{fmtUsd(account.debtUsd)}</strong>
          </div>
          <div className="card-body">
            {Number(account.debtUsd) <= 0 ? (
              <div className="po-empty-s" style={{ textAlign: "left" }}>
                Nothing borrowed yet. To start borrowing,{" "}
                <a onClick={() => navigate("/lend")} style={{ cursor: "pointer", textDecoration: "underline" }}>
                  supply some collateral
                </a>
              </div>
            ) : (
              <div className="po-list">
                <div className="po-list-row">
                  <AssetIcon sym="USDC" size={22} />
                  <span className="po-list-sym">USDC</span>
                  <span className="po-list-bal mono muted">{fmtToken(account.debt, 4)} USDC</span>
                  <span className="po-list-val mono">{fmtUsd(account.debtUsd)}</span>
                  <span className="mr-tag">Debt</span>
                </div>
                <div className="po-list-row">
                  <span className="po-dot" style={{ background: "var(--warn)" }} />
                  <span className="po-list-sym">Health factor</span>
                  <span className={`po-list-val mono ${healthClass(health)}`} style={{ marginLeft: "auto" }}>
                    {fmtHealth(health)}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      <div style={{ padding: "0 24px 24px" }}>
        <button className="ap-cta supply" onClick={() => navigate("/lend")}>Open Lend</button>
      </div>
    </div>
  );
}

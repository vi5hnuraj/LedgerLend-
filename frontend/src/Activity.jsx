import { useCallback, useEffect, useState } from "react";
import { getHistory } from "./api.js";
import { fmtToken, shortHash, timeAgo, fmtDate, short } from "./format.js";
import AssetIcon from "./AssetIcon.jsx";
import { EXPLORER } from "./config.js";

const TYPES = ["all", "supply", "withdraw", "borrow", "repay", "collateral", "trustline", "trade", "faucet", "liquidate"];

export default function Activity({ wallet, onToast, refreshKey }) {
  const [txs, setTxs] = useState([]);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState("all");

  const load = useCallback(async () => {
    if (!wallet.account) { setTxs([]); return; }
    setLoading(true);
    try {
      const res = await getHistory(wallet.account);
      setTxs(res.transactions || []);
    } catch (e) {
      onToast?.({ kind: "err", msg: e.message });
    } finally {
      setLoading(false);
    }
  }, [wallet.account, onToast]);

  useEffect(() => {
    load();
    const id = setInterval(load, 20_000);
    return () => clearInterval(id);
  }, [load, refreshKey]);

  if (!wallet.account) {
    return (
      <div className="about-card">
        <h3>Activity</h3>
        <p>Connect your Stellar wallet to see your supply, borrow, repay and collateral transaction history.</p>
        <div style={{ display: "flex", gap: 10 }}>
          <button className="primary" onClick={wallet.connect}>Connect Wallet</button>
          <button className="sm" onClick={wallet.connectDemo}>Try demo account</button>
        </div>
      </div>
    );
  }

  const shown = filter === "all" ? txs : txs.filter((t) => t.type === filter);
  const counts = {};
  for (const t of txs) counts[t.type] = (counts[t.type] || 0) + 1;

  return (
    <div style={{ padding: "24px 24px 40px" }}>
      <div className="lp-stats">
        <div className="lp-stat-card">
          <div className="lp-stat-body">
            <div className="lp-stat-label">Transactions</div>
            <div className="lp-stat-value">{txs.length}</div>
          </div>
        </div>
        <div className="lp-stat-card">
          <div className="lp-stat-body">
            <div className="lp-stat-label">Supplies</div>
            <div className="lp-stat-value">{counts.supply || 0}</div>
          </div>
        </div>
        <div className="lp-stat-card">
          <div className="lp-stat-body">
            <div className="lp-stat-label">Borrows &amp; repayments</div>
            <div className="lp-stat-value">{(counts.borrow || 0) + (counts.repay || 0)}</div>
          </div>
        </div>
        <div className="lp-stat-card networth">
          <div className="lp-stat-body">
            <div className="lp-stat-label">Account</div>
            <div className="lp-stat-value mono" style={{ fontSize: 22 }}>{short(wallet.account)}</div>
            <div className="lp-stat-subrow"><span>{wallet.mode === "demo" ? "Demo account" : "Freighter wallet"}</span></div>
          </div>
        </div>
      </div>

      <div className="card">
        <div className="card-head">
          <div className="memo-head">
            <h2>Transaction history</h2>
            <span className="sub">Every action on your LedgerLend lending account, with its real Stellar transaction hash</span>
          </div>
          <div className="flabel-row" style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {TYPES.map((t) => (
              <button
                key={t}
                className={`sm ${filter === t ? "primary" : ""}`}
                onClick={() => setFilter(t)}
              >
                {t === "all" ? `All (${txs.length})` : `${t} (${counts[t] || 0})`}
              </button>
            ))}
          </div>
        </div>
        <div className="card-body">
          <div className="list">
            {loading && shown.length === 0 && <div className="empty">Loading…</div>}
            {!loading && shown.length === 0 && (
              <div className="empty">
                No transactions yet. Use the faucet and supply assets on the{" "}
                <a className="xlink" href="/lend">Lend page →</a>
              </div>
            )}
            {shown.map((t) => (
              <div className="entry" key={t.id}>
                <div className="body">
                  <div className="l1">
                    <span className={`side ${t.type === "repay" || t.type === "withdraw" ? "sell" : "buy"}`} style={{ marginRight: 8 }}>
                      {t.type.toUpperCase()}
                    </span>
                    {t.asset && <AssetIcon sym={t.asset} size={20} />}{" "}
                    <span className="sz">{t.detail || t.type}</span>
                  </div>
                  <div className="l2">
                    <span>{fmtDate(t.ts)}</span>
                    <span>                    {timeAgo(t.ts)} · <a href={t.hash.startsWith("http") ? t.hash : `${EXPLORER}/tx/${t.hash}`} target="_blank" rel="noreferrer">explorer</a></span>
                    <span className="mono" title={t.hash}>
                    <a href={t.hash.startsWith("http") ? t.hash : `${EXPLORER}/tx/${t.hash}`} target="_blank" rel="noreferrer">
                      tx {shortHash(t.hash)}
                    </a>
                  </span>
                    <span className="mono">#{t.id}</span>
                    <a href={t.hash.startsWith("http") ? t.hash : `${EXPLORER}/tx/${t.hash}`} target="_blank" rel="noreferrer" style={{ marginLeft: 8, fontSize: 11 }}>Explorer</a>
                  </div>
                </div>
                <div className={`pnl ${t.type === "borrow" || t.type === "withdraw" ? "neg" : "pos"}`}>
                  {t.amount != null ? `${t.type === "borrow" || t.type === "withdraw" ? "−" : "+"}${fmtToken(t.amount, 4)} ${t.asset || ""}` : "—"}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="tt-hint" style={{ marginTop: 14 }}>
        Transactions recorded on Stellar testnet. Hashes link to Stellar Expert for verification.
        The XLM price used for every valuation and liquidation check is read from
        LedgerVM&apos;s proof-verified oracle on Stellar testnet.
      </div>
    </div>
  );
}

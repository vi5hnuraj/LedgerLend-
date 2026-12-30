import { useCallback, useEffect, useState } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import Nav from "./Nav.jsx";
import TickerBar from "./TickerBar.jsx";
import Lend from "./Lend.jsx";
import Trade from "./Trade.jsx";
import Swap from "./Swap.jsx";
import Portfolio from "./Portfolio.jsx";
import Activity from "./Activity.jsx";
import Proofs from "./Proofs.jsx";
import { useWallet } from "./wallet.js";
import { getConfig, getMarkets } from "./api.js";

export default function App() {
  const wallet = useWallet();
  const [config, setConfig] = useState(null);
  const [markets, setMarkets] = useState(null);
  const [toast, setToast] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [error, setError] = useState(null);

  const flash = useCallback((t) => {
    setToast(t);
    setTimeout(() => setToast(null), 5000);
  }, []);

  const refresh = useCallback(() => setRefreshKey((k) => k + 1), []);

  useEffect(() => {
    getConfig().then(setConfig).catch((e) => setError(e.message));
  }, []);

  const loadMarkets = useCallback(async () => {
    try {
      const data = await getMarkets(wallet.account || undefined);
      setMarkets(data);
      setError(null);
    } catch (e) {
      setError(e.message);
    }
  }, [wallet.account]);

  useEffect(() => {
    loadMarkets();
    const id = setInterval(loadMarkets, 20_000);
    return () => clearInterval(id);
  }, [loadMarkets, refreshKey]);

  const account = markets?.account || null;

  return (
    <div className="app">
      <Nav wallet={wallet} config={config} />

      {error && (
        <div className="card" style={{ margin: "16px 24px", padding: 14, borderColor: "rgba(239,68,68,.4)" }}>
          <span className="mono" style={{ color: "#fca5a5", fontSize: 13 }}>
            Backend: {error}
          </span>
        </div>
      )}

      <Routes>
        <Route path="/" element={<Navigate to="/trade" replace />} />
        <Route
          path="/trade"
          element={
            <Trade wallet={wallet} markets={markets} account={account} config={config} onToast={flash} refresh={refresh} />
          }
        />
        <Route
          path="/lend"
          element={
            <Lend wallet={wallet} markets={markets} account={account} config={config} onToast={flash} refresh={refresh} />
          }
        />
        <Route
          path="/lend/:sym"
          element={
            <Lend wallet={wallet} markets={markets} account={account} config={config} onToast={flash} refresh={refresh} />
          }
        />
        <Route
          path="/swap"
          element={
            <Swap wallet={wallet} markets={markets} account={account} onToast={flash} refresh={refresh} />
          }
        />
        {/* Portfolio is reached from the nav. Old /positions links land
            on the portfolio page. */}
        <Route
          path="/portfolio"
          element={
            <div style={{ padding: "24px 24px 40px" }}>
              <Portfolio wallet={wallet} markets={markets} account={account} onToast={flash} refresh={refresh} />
            </div>
          }
        />
        <Route path="/positions" element={<Navigate to="/portfolio" replace />} />
        <Route path="/activity" element={<Activity wallet={wallet} onToast={flash} refreshKey={refreshKey} />} />
        <Route path="/proofs" element={<Proofs wallet={wallet} />} />
        <Route path="*" element={<Navigate to="/trade" replace />} />
      </Routes>

      <TickerBar markets={markets} />

      {toast && <div className={`toast ${toast.kind}`}>{toast.msg}</div>}
    </div>
  );
}

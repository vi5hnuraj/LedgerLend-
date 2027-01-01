import { useCallback, useEffect, useState } from "react";
import { Navigate, Outlet, Route, Routes } from "react-router-dom";
import Nav from "./Nav.jsx";
import TickerBar from "./TickerBar.jsx";
import SymbolSearch from "./SymbolSearch.jsx";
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
  const [searchOpen, setSearchOpen] = useState(false);

  const flash = useCallback((t) => {
    setToast(t);
    setTimeout(() => setToast(null), 5000);
  }, []);

  const refresh = useCallback(() => setRefreshKey((k) => k + 1), []);

  useEffect(() => {
    getConfig().then(setConfig).catch((e) => setError(e.message));
  }, []);

  useEffect(() => {
    // Opening the page asks once without an account and again with the saved
    // one. An answer to an older question must not replace a newer one, or the
    // account disappears until the next refresh.
    let outdated = false;
    const load = async () => {
      try {
        const data = await getMarkets(wallet.account || undefined);
        if (outdated) return;
        setMarkets(data);
        setError(null);
      } catch (e) {
        if (!outdated) setError(e.message);
      }
    };
    load();
    const id = setInterval(load, 20_000);
    return () => { outdated = true; clearInterval(id); };
  }, [wallet.account, refreshKey]);

  useEffect(() => {
    const onKey = (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const account = (wallet.account && markets?.account) || null;
  const openSearch = () => setSearchOpen(true);
  const shared = { wallet, markets, account, config, onToast: flash, refresh };

  return (
    <div className="app">
      <Nav wallet={wallet} onSearch={openSearch} />

      {error && <div className="card error" role="alert">Backend: {error}</div>}

      <Routes>
        {/* The trade workspace fills the window; every other page is a column. */}
        <Route path="/trade" element={<Trade {...shared} onSearch={openSearch} />} />
        <Route element={<main className="page"><Outlet /></main>}>
          <Route path="/lend" element={<Lend {...shared} />} />
          <Route path="/lend/:sym" element={<Lend {...shared} />} />
          <Route path="/swap" element={<Swap {...shared} />} />
          <Route path="/portfolio" element={<Portfolio {...shared} />} />
          <Route path="/activity" element={<Activity wallet={wallet} onToast={flash} refreshKey={refreshKey} />} />
          <Route path="/proofs" element={<Proofs />} />
        </Route>
        <Route path="/positions" element={<Navigate to="/portfolio" replace />} />
        <Route path="*" element={<Navigate to="/trade" replace />} />
      </Routes>

      <TickerBar markets={markets} />

      {searchOpen && <SymbolSearch onClose={() => setSearchOpen(false)} />}
      {toast && <div className={`toast ${toast.kind}`}>{toast.msg}</div>}
    </div>
  );
}

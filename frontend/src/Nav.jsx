import { useState, useRef, useEffect } from "react";
import { Link, useLocation } from "react-router-dom";
import { short } from "./format.js";
import { EXPLORER } from "./config.js";

export default function Nav({ wallet, config }) {
  const [walletOpen, setWalletOpen] = useState(false);
  const walletRef = useRef(null);
  const { pathname } = useLocation();

  useEffect(() => {
    const onClick = (e) => {
      if (walletRef.current && !walletRef.current.contains(e.target)) setWalletOpen(false);
    };
    document.addEventListener("mousedown", onClick);
    return () => document.removeEventListener("mousedown", onClick);
  }, []);

  const active = (prefix) => (prefix === "/" ? pathname === "/" : pathname.startsWith(prefix));

  return (
    <div className="nav">
      <Link to="/trade" className="nav-brand" style={{ textDecoration: "none", color: "inherit" }}>
        <div className="logo"><img src="/ledgerlend-mark.svg" alt="" width="34" height="34" /></div>
        <h1>LedgerLend</h1>
      </Link>

      <div className="nav-links">
        <Link className={`nav-link ${active("/trade") ? "active" : ""}`} to="/trade">
          Trade
        </Link>
        <Link className={`nav-link ${active("/swap") ? "active" : ""}`} to="/swap">
          Swap
        </Link>
        <Link className={`nav-link ${active("/lend") ? "active" : ""}`} to="/lend">
          Lend
        </Link>
        <Link className={`nav-link ${active("/portfolio") ? "active" : ""}`} to="/portfolio">
          Portfolio
        </Link>
        <Link className={`nav-link ${active("/activity") ? "active" : ""}`} to="/activity">
          Activity
        </Link>
        <Link className={`nav-link ${active("/proofs") ? "active" : ""}`} to="/proofs">
          Proofs
        </Link>
      </div>

      <div className="nav-right">
        <a
          className="badge"
          href="https://stellar.expert/explorer/testnet"
          target="_blank"
          rel="noreferrer"
          title="LedgerLend runs on Stellar Testnet (Soroban)"
          style={{ textDecoration: "none", color: "inherit" }}
        >
          <span className="dot" /> Stellar Testnet
        </a>
        {wallet.account ? (
          <div className="nav-dropdown" ref={walletRef}>
            <button
              className={`badge ok mono wallet-chip ${walletOpen ? "on" : ""}`}
              onClick={() => setWalletOpen((o) => !o)}
              title={wallet.account}
            >
              {short(wallet.account)} ▾
            </button>
            {walletOpen && (
              <div className="nav-dropdown-menu wallet-menu">
                <div className="wallet-menu-head mono">
                  {wallet.account}
                  <div style={{ opacity: 0.65, marginTop: 4 }}>
                    {wallet.mode === "demo"
                      ? "Demo account (Stellar testnet)"
                      : `${wallet.walletName || "Stellar wallet"} · testnet`}
                  </div>
                </div>
                <button
                  onClick={() => {
                    navigator.clipboard?.writeText(wallet.account);
                    setWalletOpen(false);
                  }}
                >
                  Copy address
                </button>
                {wallet.mode !== "demo" && (
                  <button
                    onClick={() => {
                      setWalletOpen(false);
                      wallet.connect();
                    }}
                  >
                    Switch wallet
                  </button>
                )}
                <button
                  onClick={() => {
                    window.open(`${EXPLORER}/account/${wallet.account}`, "_blank");
                    setWalletOpen(false);
                  }}
                >
                  View on Stellar Expert ↗
                </button>
                <button
                  className="danger"
                  onClick={() => {
                    wallet.disconnect();
                    setWalletOpen(false);
                  }}
                >
                  Disconnect
                </button>
              </div>
            )}
          </div>
        ) : (
          <>
            {wallet.mode === null && wallet.error && (
              <div className="nav-wallet-err" role="alert">
                <span>{wallet.error}</span>
                {/freighter|varial|extension|install/i.test(wallet.error || "") && (
                  <a href="https://freighter.app" target="_blank" rel="noreferrer">
                    Get Freighter ↗
                  </a>
                )}
              </div>
            )}
            <button className="primary" onClick={wallet.connect} disabled={wallet.connecting}>
              {wallet.connecting ? "Connecting…" : "Connect Wallet"}
            </button>
            <button className="sm" onClick={wallet.connectDemo} title="Use a ready demo account already funded with testnet XLM">
              Demo
            </button>
          </>
        )}
      </div>
    </div>
  );
}

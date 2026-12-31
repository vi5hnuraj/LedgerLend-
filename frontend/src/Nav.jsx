import { Link, useLocation } from "react-router-dom";
import { short } from "./format.js";
import { EXPLORER } from "./config.js";
import { toggleTheme, useTheme } from "./theme.js";
import Icon from "./icons.jsx";
import Menu from "./Menu.jsx";

const LINKS = [
  { to: "/trade", label: "Trade" },
  { to: "/swap", label: "Swap" },
  { to: "/lend", label: "Lend" },
  { to: "/portfolio", label: "Portfolio" },
  { to: "/activity", label: "Activity" },
  { to: "/proofs", label: "Proofs" },
];

function WalletMenu({ wallet }) {
  return (
    <Menu
      className="nav-wallet"
      menuClass="right"
      title={wallet.account}
      label="Wallet menu"
      trigger={<><i className="dot" /><span className="mono">{short(wallet.account)}</span><Icon name="chevron" size={14} /></>}
    >
      {(close) => (
        <>
          <div className="menu-head">
            <span className="mono">{wallet.account}</span>
            <em>
              {wallet.mode === "demo"
                ? "Demo account (Stellar testnet)"
                : `${wallet.walletName || "Stellar wallet"} · testnet`}
            </em>
          </div>
          <button onClick={() => { navigator.clipboard?.writeText(wallet.account); close(); }}>Copy address</button>
          {wallet.mode !== "demo" && (
            <button onClick={() => { close(); wallet.connect(); }}>Switch wallet</button>
          )}
          <button onClick={() => { window.open(`${EXPLORER}/account/${wallet.account}`, "_blank", "noopener"); close(); }}>
            View on Stellar Expert <Icon name="external" size={14} className="end" />
          </button>
          <button className="danger" onClick={() => { wallet.disconnect(); close(); }}>Disconnect</button>
        </>
      )}
    </Menu>
  );
}

export default function Nav({ wallet, onSearch }) {
  const { pathname } = useLocation();
  const theme = useTheme();
  const themeLabel = theme === "dark" ? "Switch to white theme" : "Switch to black theme";

  return (
    <header className="nav">
      <Link to="/trade" className="nav-brand" aria-label="LedgerLend home">
        <img src="/ledgerlend-mark.svg" alt="" width="28" height="28" />
        <span>LedgerLend</span>
      </Link>

      <button className="nav-search" onClick={onSearch} aria-label="Search markets" title="Search markets (Ctrl+K)">
        <Icon name="search" size={18} />
        <span>Search</span>
        <kbd>Ctrl+K</kbd>
      </button>

      <nav className="nav-links">
        {LINKS.map((l) => (
          <Link key={l.to} to={l.to} className={`nav-link ${pathname.startsWith(l.to) ? "active" : ""}`}>
            {l.label}
          </Link>
        ))}
      </nav>

      <div className="nav-right">
        <a className="nav-net" href={EXPLORER} target="_blank" rel="noreferrer" title="LedgerLend runs on Stellar Testnet (Soroban)">
          <i className="dot" /> <span>Stellar Testnet</span>
        </a>
        <button className="icon-btn" onClick={toggleTheme} aria-label={themeLabel} title={themeLabel}>
          <Icon name={theme === "dark" ? "sun" : "moon"} />
        </button>
        {wallet.account ? (
          <WalletMenu wallet={wallet} />
        ) : (
          <>
            <button onClick={wallet.connectDemo} title="Use a ready demo account already funded with testnet XLM">
              Demo
            </button>
            <button className="primary" onClick={wallet.connect} disabled={wallet.connecting}>
              {wallet.connecting ? "Connecting…" : "Connect wallet"}
            </button>
            {wallet.mode === null && wallet.error && (
              <div className="nav-wallet-err" role="alert">
                <span>{wallet.error}</span>
                {/freighter|varial|extension|install/i.test(wallet.error) && (
                  <a href="https://freighter.app" target="_blank" rel="noreferrer">Get Freighter ↗</a>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </header>
  );
}

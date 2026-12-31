import { useCallback, useEffect, useState } from "react";
import { StellarWalletsKit } from "@creit.tech/stellar-wallets-kit";
import { defaultModules } from "@creit.tech/stellar-wallets-kit/modules/utils";
import { Networks } from "@creit.tech/stellar-wallets-kit/types";
import { getConfig } from "./api.js";
import { subscribeTheme, token } from "./theme.js";

const STORE_KEY = "ledgerlend-stellar-session";

export const FREIGHTER_URL = "https://freighter.app";

// The kit's built-in connect modal takes literal colours, so it gets the active
// theme's token values and is re-themed whenever the theme changes.
const kitTheme = () => ({
  background: token("--raised"),
  "background-secondary": token("--fill"),
  "foreground-strong": token("--strong"),
  foreground: token("--text"),
  "foreground-secondary": token("--muted"),
  primary: token("--accent"),
  "primary-foreground": token("--on-accent"),
  transparent: "transparent",
  lighter: token("--fill"),
  light: token("--hover"),
  "light-gray": token("--line-2"),
  gray: token("--muted"),
  danger: token("--down"),
  border: token("--line-2"),
  shadow: token("--scrim"),
  "border-radius": token("--radius"),
  "font-family": "Inter, system-ui, -apple-system, sans-serif",
});

let kitPromise = null;

// MetaMask reaches Stellar through its multichain API. When the browser's
// MetaMask has no Stellar scope support (older build, or the Stellar snap not
// enabled) it rejects the session with a cryptic scope error instead of
// naming the problem — translate it into something actionable.
export function connectErrorMessage(msg) {
  if (/scopes? (are|is|were) not supported|unsupported (requested )?scopes?|stellar[^.]*not (available|supported)/i.test(msg)) {
    return "MetaMask can't connect to LedgerLend — its Stellar integration only supports mainnet (stellar:pubnet) and LedgerLend runs on Stellar Testnet. Connect Freighter, xBull, Varial or Lobstr instead.";
  }
  return msg;
}

// One kit instance for the whole app: every Stellar wallet the ecosystem ships
// (Varial/Freighter, xBull, Albedo, MetaMask, Lobstr, Bitget, Rabet, Hana,
// OneKey, Scopuly, D'CENT, Klever, Fordefi, GhostSig, Cactus Link…) through a
// single connect modal. WalletConnect is added only when the app has its own
// project id — that is the route for OKX and other mobile wallets.
export function getWalletKit() {
  if (!kitPromise) {
    kitPromise = (async () => {
      const modules = [...defaultModules()];
      const projectId = import.meta.env?.VITE_WALLETCONNECT_PROJECT_ID;
      if (projectId) {
        try {
          const wc = await import("@creit.tech/stellar-wallets-kit/modules/wallet-connect");
          modules.push(
            new wc.WalletConnectModule({
              projectId,
              metadata: {
                name: "LedgerLend",
                description: "Stellar lending with proof-verified prices",
                icons: [`${window.location.origin}/ledgerlend-mark.svg`],
                url: window.location.origin,
              },
              allowedChains: [wc.WalletConnectTargetChain.TESTNET],
            }),
          );
        } catch (e) {
          console.warn("WalletConnect module unavailable:", e);
        }
      }
      StellarWalletsKit.init({
        modules,
        network: Networks.TESTNET,
        theme: kitTheme(),
        // Show every wallet, installed or not, with its install link — a user
        // who has MetaMask but not Varial should still find MetaMask here.
        authModal: { showInstallLabel: true, hideUnsupportedWallets: false },
      });
      subscribeTheme(() => StellarWalletsKit.setTheme(kitTheme()));
      return StellarWalletsKit;
    })();
  }
  return kitPromise;
}

// Stellar wallet connection through Stellar Wallets Kit. A demo account is
// offered so the dashboard can be tried without any wallet installed.
export function useWallet() {
  const [account, setAccount] = useState(null);
  const [mode, setMode] = useState(null); // "wallet" | "demo"
  const [walletId, setWalletId] = useState(null);
  const [walletName, setWalletName] = useState(null);
  const [network, setNetwork] = useState(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState(null);
  const [demoAccount, setDemoAccount] = useState(null);

  useEffect(() => {
    let dead = false;
    getConfig()
      .then((c) => {
        if (!dead) setDemoAccount(c.demoAccount);
      })
      .catch(() => {});
    try {
      const saved = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
      if (saved?.address) {
        setAccount(saved.address);
        setMode(saved.mode || "demo");
        setWalletId(saved.walletId || null);
        setWalletName(saved.walletName || null);
        if (saved.mode !== "demo") {
          // Rehydrate the kit after a reload so signing works straight away —
          // the kit keeps the selected module and address in its own storage.
          getWalletKit()
            .then(async (kit) => {
              try {
                const { address } = await kit.getAddress();
                if (!dead && address) setAccount(address);
              } catch { /* keep the address we already have */ }
            })
            .catch(() => {});
        }
      }
    } catch { /* ignore */ }
    return () => { dead = true; };
  }, []);

  const persist = (address, m, id = null, name = null) => {
    setAccount(address);
    setMode(m);
    setWalletId(id);
    setWalletName(name);
    setError(null);
    try {
      if (address) localStorage.setItem(STORE_KEY, JSON.stringify({ address, mode: m, walletId: id, walletName: name }));
      else localStorage.removeItem(STORE_KEY);
    } catch { /* ignore */ }
  };

  const connect = useCallback(async () => {
    setConnecting(true);
    setError(null);
    try {
      const kit = await getWalletKit();
      // The kit probes every wallet with a 1s budget when the modal opens.
      // A cold extension (just installed, first launch of the session, still
      // waking up) can miss that window, get flagged "not available", and a
      // click would open its download page instead of connecting. Re-probe
      // while the modal is up so installed wallets flip to "Connect".
      const modal = kit.authModal();
      const probes = [1300, 3500].map((ms) =>
        setTimeout(() => { kit.refreshSupportedWallets().catch(() => {}); }, ms),
      );
      let settled;
      try {
        settled = await modal;
      } finally {
        probes.forEach(clearTimeout);
      }
      const { address } = settled;
      if (!address) throw new Error("The wallet did not return an account. Unlock it and approve this site, then try again.");

      let id = null;
      let name = null;
      try {
        const mod = kit.selectedModule;
        id = mod?.productId || null;
        name = mod?.productName || null;
      } catch { /* module unknown — signing will re-select it */ }

      persist(address, "wallet", id, name);

      let refuse = null;
      try {
        const net = await kit.getNetwork();
        if (net?.networkPassphrase && net.networkPassphrase !== Networks.TESTNET) {
          const isMetaMask = /metamask/i.test(`${name || ""} ${id || ""}`);
          if (isMetaMask) {
            // MetaMask's Stellar adapter only exists for pubnet (SEP-0043
            // scope `stellar:pubnet`), so it can never sign for the testnet
            // LedgerLend trades on. Refuse the connection now instead of failing
            // at the first trade with an SDK passphrase error.
            persist(null, null, null, null);
            refuse =
              "MetaMask's Stellar account is mainnet-only, and LedgerLend runs on Stellar Testnet. Connect Freighter, xBull, Varial or Lobstr instead.";
          } else {
            window.dispatchEvent(
              new CustomEvent("ledgerlend:toast", {
                detail: `${name || "Wallet"} is on ${net.network} — switch it to Testnet before trading.`,
              }),
            );
          }
        }
        setNetwork(refuse ? null : net?.network || null);
      } catch { /* not every wallet reports its network */ }
      if (refuse) throw new Error(refuse);
    } catch (e) {
      const msg = connectErrorMessage(e?.message || String(e));
      // Closing the picker is a normal action, not an error.
      if (!(e?.code === -1 && /closed/i.test(msg))) setError(msg);
    } finally {
      setConnecting(false);
    }
  }, []);

  const connectDemo = useCallback(async () => {
    try {
      let demo = demoAccount;
      if (!demo) {
        const cfg = await getConfig();
        demo = cfg.demoAccount;
        setDemoAccount(demo);
      }
      if (demo) persist(demo, "demo");
    } catch (e) {
      setError(e.message || String(e));
    }
  }, [demoAccount]);

  const disconnect = useCallback(async () => {
    try {
      const kit = await getWalletKit();
      await kit.disconnect();
    } catch { /* nothing to disconnect */ }
    persist(null, null, null, null);
    setNetwork(null);
  }, []);

  return {
    account,
    mode,
    walletId,
    walletName,
    network,
    connecting,
    error,
    demoAccount,
    connect,
    connectDemo,
    disconnect,
  };
}

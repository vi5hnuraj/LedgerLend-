import { prepareAction, submitTx } from "./api.js";

// A wallet locked to mainnet (MetaMask's Stellar adapter is pubnet-only)
// cannot sign LedgerLend's testnet XDR — say so plainly instead of leaking the
// SDK's network-passphrase error into the toast.
function friendlySignError(msg) {
  if (/unknown network passphrase|unsupported network/i.test(msg)) {
    return "This wallet can't sign for Stellar Testnet — LedgerLend runs on testnet. Connect Freighter, xBull, Varial or Lobstr.";
  }
  return msg;
}

// Execute an action on the backend. Mode is "demo" (the backend signs with the
// demo key) or any wallet mode (the connected wallet signs here in the browser
// through Stellar Wallets Kit). Returns { ok, hash, status, error? }.
export async function executeAction({ user, mode, action, walletId, ...rest }) {
  let prep;
  try {
    prep = await prepareAction({ user, mode, action, ...rest });
  } catch (e) {
    return { ok: false, error: e.message };
  }

  if (prep.done) {
    // Demo mode: backend signed + submitted.
    return { ok: true, hash: prep.hash, status: prep.status };
  }

  // Wallet mode: frontend signs then submits.
  if (!prep.xdr) return { ok: false, error: "No XDR returned from backend" };

  let signedXdr;
  try {
    const { getWalletKit } = await import("./wallet.js");
    const kit = await getWalletKit();
    if (walletId) {
      try { kit.setWallet(walletId); } catch { /* already the active module */ }
    }
    const res = await kit.signTransaction(prep.xdr, {
      networkPassphrase: prep.networkPassphrase,
      address: user,
    });
    if (res?.error) throw new Error(res.error?.message || String(res.error));
    signedXdr = res?.signedTxXdr || res?.signedTransaction;
    if (!signedXdr) throw new Error("The wallet did not return a signed transaction");
  } catch (e) {
    return { ok: false, error: friendlySignError(e?.message || "Signing failed") };
  }

  try {
    const r = await submitTx(signedXdr);
    return { ok: true, hash: r.hash, status: r.status };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

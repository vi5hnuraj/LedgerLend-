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
const RETRY_DELAY_MS = 2500;

// A failed Soroban transaction changes no state. Right after a previous step
// confirms, a multi-step flow (supply -> borrow -> swap) can briefly see stale
// RPC state and fail on chain, so retry that error once after a short pause.
const isTransientTxFailure = (msg) => /Transaction failed on chain .*No state changed/i.test(msg || "");

export async function executeAction(params) {
  let last = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    last = await executeActionOnce(params);
    if (last.ok || !isTransientTxFailure(last.error)) return last;
    if (attempt === 0) await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
  }
  return last;
}

async function executeActionOnce({ user, mode, action, walletId, ...rest }) {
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

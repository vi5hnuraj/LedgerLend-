// Seed the LedgerLend lending pool and demo account with REAL Stellar testnet assets.
// Uses the admin key from `stellar keys show eqora-admin` (env ADMIN_SECRET overrides).
// Run: ADMIN_SECRET=S... node backend/scripts/seed-testnet.mjs   (or npm run seed)
import crypto from "node:crypto";
import {
  Contract,
  TransactionBuilder,
  scValToNative,
  rpc,
  Horizon,
  Keypair,
  Asset,
  Address,
  Operation,
  xdr,
  nativeToScVal,
} from "@stellar/stellar-sdk";

const NETWORK = "Test SDF Network ; September 2015";
const HORIZON = process.env.HORIZON_URL || "https://horizon-testnet.stellar.org";
const RPC = process.env.SOROBAN_RPC_URL || "https://soroban-testnet.stellar.org";
const POOL = process.env.POOL || "CAHDDD47ICAXNEDNUSWCPA3RGE2L5ZHM6YYSQ4ZXO3KTV53T26XYANJW";
const USDC_ISSUER = process.env.USDC_ISSUER || "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const DEMO_SEED = "eqora-demo-account-v1";

const horizon = new Horizon.Server(HORIZON);
const rpcServer = new rpc.Server(RPC, { allowHttp: false });
const USDC = new Asset("USDC", USDC_ISSUER);

function deriveDemo() {
  return Keypair.fromRawEd25519Seed(crypto.createHash("sha256").update(DEMO_SEED).digest());
}

async function getAdminSecret() {
  if (process.env.ADMIN_SECRET) return process.env.ADMIN_SECRET;
  // Try the Stellar CLI key store (local dev only). The existing testnet key
  // is named eqora-admin; ledgerlend-admin is accepted as an alias name.
  const names = process.env.ADMIN_KEY_NAME
    ? [process.env.ADMIN_KEY_NAME]
    : ["ledgerlend-admin", "eqora-admin"];
  const { execSync } = await import("node:child_process");
  for (const name of names) {
    try {
      const out = execSync(`stellar keys show ${name}`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
      const m = out.match(/S[A-Z2-7]{55}/);
      if (m) return m[0];
    } catch { /* try the next key name */ }
  }
  throw new Error("Set ADMIN_SECRET env var, or add a Stellar CLI key named ledgerlend-admin or eqora-admin");
}

const adminSecret = await getAdminSecret();
const adminKp = Keypair.fromSecret(adminSecret);
const adminPub = adminKp.publicKey();
const demoKp = deriveDemo();
const demoPub = demoKp.publicKey();
console.log("admin:", adminPub);
console.log("demo :", demoPub);

const ONE = 10_000_000n;
const u = (n) => BigInt(Math.round(n * 1e7));

async function loadAccount(pub) {
  return horizon.loadAccount(pub);
}

async function submitClassic(tx) {
  try {
    const r = await horizon.submitTransaction(tx);
    console.log("  classic tx:", r.hash);
    return r.hash;
  } catch (e) {
    const codes = e?.response?.data?.extras?.result_codes;
    throw new Error("classic submit failed: " + JSON.stringify(codes || e.message));
  }
}

async function submitSoroban(tx) {
  const sent = await rpcServer.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error("soroban send error: " + JSON.stringify(sent));
  const hash = sent.hash;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const t = await rpcServer.getTransaction(hash);
    if (t.status === "SUCCESS") { console.log("  soroban tx:", hash); return hash; }
    if (t.status === "FAILED") throw new Error("soroban tx failed: " + hash);
  }
  throw new Error("soroban tx pending too long: " + hash);
}

async function invokePool(method, userPub, assetIdx, amountUnits, signer) {
  const account = await loadAccount(userPub === adminPub ? adminPub : userPub);
  // load account for the signer (the one paying fees). For demo calls use demo account.
  const feePayer = signer === demoKp ? demoPub : adminPub;
  const acct = await loadAccount(feePayer);
  const args = [
    new Address(userPub).toScVal(),
    xdr.ScVal.scvU32(assetIdx),
    nativeToScVal(BigInt(amountUnits), { type: "i128" }),
  ];
  if (method === "set_collateral") {
    // amount replaced by bool
    args[2] = xdr.ScVal.scvBool(true);
  }
  const tx = new TransactionBuilder(acct, { fee: "1000000", networkPassphrase: NETWORK })
    .addOperation(new Contract(POOL).call(method, ...args))
    .setTimeout(120)
    .build();
  const sim = await rpcServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`simulate ${method}: ${sim.error}`);
  const tx2 = rpc.assembleTransaction(tx, sim).build();
  tx2.sign(signer);
  return submitSoroban(tx2);
}

async function ensureTrustline(pub, kp) {
  try {
    const acc = await loadAccount(pub);
    const has = acc.balances.some((b) => b.asset_code === "USDC" && b.asset_issuer === USDC_ISSUER);
    if (has) { console.log(pub.slice(0,6), "already has USDC trustline"); return; }
  } catch { /* funded below */ }
  const acct = await loadAccount(pub);
  const tx = new TransactionBuilder(acct, { fee: "100000", networkPassphrase: NETWORK })
    .addOperation(Operation.changeTrust({ asset: USDC }))
    .setTimeout(120)
    .build();
  tx.sign(kp);
  await submitClassic(tx);
  console.log(pub.slice(0,6), "USDC trustline added");
}

async function swapXlmToUsdc(pub, kp, xlmAmount, destMinUsdc) {
  const acct = await loadAccount(pub);
  const tx = new TransactionBuilder(acct, { fee: "100000", networkPassphrase: NETWORK })
    .addOperation(Operation.pathPaymentStrictSend({
      sendAsset: Asset.native(),
      sendAmount: String(xlmAmount),
      destination: pub,
      destAsset: USDC,
      destMin: String(destMinUsdc),
      path: [],
    }))
    .setTimeout(120)
    .build();
  tx.sign(kp);
  await submitClassic(tx);
  console.log(pub.slice(0,6), "swapped", xlmAmount, "XLM -> USDC");
}

async function fundDemo() {
  try {
    const res = await fetch(`https://friendbot.stellar.org/?addr=${encodeURIComponent(demoPub)}`, { signal: AbortSignal.timeout(25_000) });
    const body = await res.json().catch(() => null);
    if (res.ok) console.log("demo funded by friendbot:", body?.hash);
    else console.log("friendbot:", res.status, body?.detail || "already funded");
  } catch (e) { console.log("friendbot error:", e.message); }
}

async function main() {
  // 1. Admin USDC trustline
  console.log("\n[1] admin USDC trustline");
  await ensureTrustline(adminPub, adminKp);

  // 2. Admin swaps XLM -> USDC for pool USDC liquidity
  console.log("\n[2] admin swap 300 XLM -> USDC");
  try { await swapXlmToUsdc(adminPub, adminKp, "300", "1"); } catch (e) { console.log("  swap skipped:", e.message); }

  // 3. Admin supplies 1000 XLM + 200 USDC to pool
  console.log("\n[3] admin supply XLM");
  await invokePool("supply", adminPub, 0, u(1000), adminKp);
  console.log("[3b] admin supply USDC");
  try { await invokePool("supply", adminPub, 1, u(200), adminKp); } catch (e) { console.log("  usdc supply skipped:", e.message); }

  // 4. Demo account setup
  console.log("\n[4] demo friendbot");
  await fundDemo();
  // wait a bit for funding to settle
  await new Promise((r) => setTimeout(r, 3000));

  console.log("\n[5] demo USDC trustline");
  await ensureTrustline(demoPub, demoKp);

  console.log("\n[6] demo swap 100 XLM -> USDC");
  try { await swapXlmToUsdc(demoPub, demoKp, "100", "1"); } catch (e) { console.log("  swap skipped:", e.message); }

  console.log("\n[7] demo supply 200 XLM to pool");
  try { await invokePool("supply", demoPub, 0, u(200), demoKp); } catch (e) { console.log("  supply skipped:", e.message); }

  console.log("\n[8] demo enable XLM collateral");
  try {
    const acct = await loadAccount(demoPub);
    const tx = new TransactionBuilder(acct, { fee: "1000000", networkPassphrase: NETWORK })
      .addOperation(new Contract(POOL).call("set_collateral", new Address(demoPub).toScVal(), xdr.ScVal.scvU32(0), xdr.ScVal.scvBool(true)))
      .setTimeout(120).build();
    const sim = await rpcServer.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
    const tx2 = rpc.assembleTransaction(tx, sim).build();
    tx2.sign(demoKp);
    await submitSoroban(tx2);
  } catch (e) { console.log("  collateral skipped:", e.message); }

  console.log("\n[9] demo borrow 30 USDC");
  try { await invokePool("borrow", demoPub, 0, u(30), demoKp); } catch (e) { console.log("  borrow skipped:", e.message); }

  console.log("\nDone. Verifying reserves + demo account...");
  // verify
  const r = await rpcServer.simulateTransaction(
    new TransactionBuilder(await loadAccount(adminPub), { fee: "100", networkPassphrase: NETWORK })
      .addOperation(new Contract(POOL).call("reserves"))
      .setTimeout(60).build()
  );
  const jsonSafe = (v) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
  console.log("reserves:", jsonSafe(scValToNative(r.result.retval)));
  try {
    const a = await rpcServer.simulateTransaction(
      new TransactionBuilder(await loadAccount(adminPub), { fee: "100", networkPassphrase: NETWORK })
        .addOperation(new Contract(POOL).call("account", new Address(demoPub).toScVal()))
        .setTimeout(60).build()
    );
    console.log("demo account:", jsonSafe(scValToNative(a.result.retval)));
  } catch (e) { console.log("demo account read failed:", e.message); }
}

main().catch((e) => { console.error("SEED FAILED:", e); process.exit(1); });

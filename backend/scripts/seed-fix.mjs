import { Contract, TransactionBuilder, rpc, Horizon, Address, xdr, nativeToScVal, scValToNative, Keypair } from "@stellar/stellar-sdk";
import crypto from "node:crypto";

const NETWORK = "Test SDF Network ; September 2015";
const HORIZON = "https://horizon-testnet.stellar.org";
const RPC = "https://soroban-testnet.stellar.org";
const POOL = "CAHDDD47ICAXNEDNUSWCPA3RGE2L5ZHM6YYSQ4ZXO3KTV53T26XYANJW";
const horizon = new Horizon.Server(HORIZON);
const rpcServer = new rpc.Server(RPC, { allowHttp: false });

function deriveDemo() {
  return Keypair.fromRawEd25519Seed(crypto.createHash("sha256").update("eqora-demo-account-v1").digest());
}

const adminKp = Keypair.fromSecret(process.env.ADMIN_SECRET);
const adminPub = adminKp.publicKey();
const demoKp = deriveDemo();
const demoPub = demoKp.publicKey();
const u = (n) => BigInt(Math.round(n * 1e7));

async function loadAccount(pub) {
  return horizon.loadAccount(pub);
}
async function submitSoroban(tx) {
  const sent = await rpcServer.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error("send error: " + JSON.stringify(sent));
  const hash = sent.hash;
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 1000));
    const t = await rpcServer.getTransaction(hash);
    if (t.status === "SUCCESS") {
      console.log("  tx:", hash);
      return hash;
    }
    if (t.status === "FAILED") throw new Error("tx failed: " + hash);
  }
  throw new Error("tx pending: " + hash);
}
async function invoke(method, userPub, signer, args) {
  const feePayer = signer === demoKp ? demoPub : adminPub;
  const acct = await loadAccount(feePayer);
  const tx = new TransactionBuilder(acct, { fee: "1000000", networkPassphrase: NETWORK })
    .addOperation(new Contract(POOL).call(method, ...args))
    .setTimeout(120).build();
  const sim = await rpcServer.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error("simulate " + method + ": " + sim.error);
  const tx2 = rpc.assembleTransaction(tx, sim).build();
  tx2.sign(signer);
  return submitSoroban(tx2);
}

console.log("\n[1] admin supply 200 USDC");
await new Promise((r) => setTimeout(r, 4000));
try {
  await invoke("supply", adminPub, adminKp, [
    new Address(adminPub).toScVal(),
    xdr.ScVal.scvU32(1),
    nativeToScVal(u(200), { type: "i128" }),
  ]);
} catch (e) {
  console.log("  err:", e.message);
}

console.log("\n[2] demo enable XLM collateral");
await new Promise((r) => setTimeout(r, 4000));
try {
  await invoke("set_collateral", demoPub, demoKp, [
    new Address(demoPub).toScVal(),
    xdr.ScVal.scvU32(0),
    xdr.ScVal.scvBool(true),
  ]);
} catch (e) {
  console.log("  err:", e.message);
}

console.log("\n[3] demo borrow 30 USDC");
await new Promise((r) => setTimeout(r, 4000));
try {
  await invoke("borrow", demoPub, demoKp, [
    new Address(demoPub).toScVal(),
    nativeToScVal(u(30), { type: "i128" }),
  ]);
} catch (e) {
  console.log("  err:", e.message);
}

console.log("\nDone. Verifying...");
await new Promise((r) => setTimeout(r, 3000));
const acct = await loadAccount(adminPub);
const tx = new TransactionBuilder(acct, { fee: "100", networkPassphrase: NETWORK })
  .addOperation(new Contract(POOL).call("reserves"))
  .setTimeout(60).build();
const sim = await rpcServer.simulateTransaction(tx);
console.log("reserves:", JSON.stringify(scValToNative(sim.result.retval)));
try {
  const tx2 = new TransactionBuilder(await loadAccount(adminPub), { fee: "100", networkPassphrase: NETWORK })
    .addOperation(new Contract(POOL).call("account", new Address(demoPub).toScVal()))
    .setTimeout(60).build();
  const sim2 = await rpcServer.simulateTransaction(tx2);
  console.log("demo account:", JSON.stringify(scValToNative(sim2.result.retval)));
} catch (e) {
  console.log("demo account read failed:", e.message);
}
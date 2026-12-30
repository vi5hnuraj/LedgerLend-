import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(dir, "..", "..");

dotenv.config({ path: path.join(repoRoot, "backend", ".env") });

const deploymentFile = path.join(repoRoot, "contracts", "deployments", "testnet.json");
let deployment = null;
try {
  deployment = JSON.parse(fs.readFileSync(deploymentFile, "utf8"));
} catch {
  deployment = null;
}

export const config = {
  port: Number(process.env.PORT || 8787),
  network: "testnet",
  networkPassphrase: "Test SDF Network ; September 2015",
  rpcUrl: process.env.SOROBAN_RPC_URL || "https://soroban-testnet.stellar.org",
  horizonUrl: process.env.HORIZON_URL || "https://horizon-testnet.stellar.org",
  poolAddress: process.env.LENDING_POOL_ADDRESS || deployment?.contracts?.LendingPool || null,
  oracleAddress:
    process.env.LEDGERVM_PRICE_CONTRACT ||
    deployment?.contracts?.LedgerVmPriceConsumer ||
    "CA2OE3AHOD3H5OYHA7Z7HMWNT74UFEUBJKWJV2SIWBDKY62LQPLREQLE",
  verifierAddress:
    process.env.LEDGERVM_VERIFIER ||
    deployment?.contracts?.LedgerVmVerifier ||
    "CACIYXDY3GE5LRLNF3YF2BUCZLNSU2H3XE4PMZCEKVJLAZFKZ6LOP6GU",
  xlmSac: deployment?.contracts?.XLM_SAC || null,
  usdcSac: deployment?.contracts?.USDC_SAC || null,
  admin: process.env.ADMIN_ADDRESS || deployment?.admin || null,
  usdcIssuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  deployment,
  dataDir: path.join(repoRoot, "backend", "data"),
  stateFile: path.join(repoRoot, "backend", "data", "state.json"),
  proofsDir: path.join(repoRoot, "backend", "data", "proofs"),
};

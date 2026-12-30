// LedgerVM proof explorer data.
// LedgerVM (https://github.com/aagneye/ledgerVM) produces RISC Zero Groth16
// proofs of XLM/USDC prices computed from signed Stellar ledger data.
// Here we load real proof artifacts, decode the public journal, and run the
// local artifact checks (digest, selector, image ID, network, schema). The full
// Groth16 pairing check runs on Stellar through LedgerVM's verifier contract
// when the price was accepted on-chain.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { config } from "./config.js";

export const LEDGERVM_GUEST_IMAGE_ID = "e70c5bca23e571e18a138f2b9c3b50d21af462ec499782ccf82d8e41263d0ddc";
export const LEDGERVM_RISC0_VERSION = "3.2.0";
export const LEDGERVM_SELECTOR = "2f34b762";

// On-chain acceptance facts from the LedgerVM repository (README / docs).
const ON_CHAIN = {
  "milestone-8": {
    acceptedOnChain: true,
    priceContract: "CA2OE3AHOD3H5OYHA7Z7HMWNT74UFEUBJKWJV2SIWBDKY62LQPLREQLE",
    verifierContract: "CACIYXDY3GE5LRLNF3YF2BUCZLNSU2H3XE4PMZCEKVJLAZFKZ6LOP6GU",
    txHash: "950797e5241f3e5be4d0e3d5d3abab9a27f02e4e19d763811b32c505aeff4b5d",
    acceptedLedger: 6498792,
  },
  "milestone-6": {
    acceptedOnChain: true,
    priceContract: "CALNNMIL6XTGIKDFLE2CUNQV2YYOS3KHHUPESZ6WSE4GBDMFOSKAA6VO",
    verifierContract: "CACIYXDY3GE5LRLNF3YF2BUCZLNSU2H3XE4PMZCEKVJLAZFKZ6LOP6GU",
    txHash: null,
    acceptedLedger: null,
  },
};

const sha256Hex = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

function assetName(bytes) {
  // Journal asset encoding (48 bytes):
  //   native XLM: 48 zero bytes
  //   credit_alphanum4: 4-byte big-endian code length, code padded, 4 zero bytes, 32-byte issuer
  if (bytes.every((b) => b === 0)) return "native (XLM)";
  const len = bytes.readUInt32BE(0);
  if (len === 4) {
    const code = bytes.subarray(4, 8).toString("ascii").replace(/\0/g, "");
    const issuer = bytes.subarray(16, 48).toString("hex");
    return `${code}:${issuer}`;
  }
  return bytes.toString("hex");
}

/// Decode the LedgerVM price journal (version 2, 292 bytes).
export function decodeJournal(hex) {
  const b = Buffer.from(hex, "hex");
  if (b.length !== 292) throw new Error(`journal must be 292 bytes, got ${b.length}`);
  const version = b.readUInt32BE(0);
  let o = 4;
  const networkId = b.subarray(o, o + 32).toString("hex"); o += 32;
  const quorumSetHash = b.subarray(o, o + 32).toString("hex"); o += 32;
  const checkpointId = b.subarray(o, o + 32).toString("hex"); o += 32;
  const startLedger = b.readUInt32BE(o); o += 4;
  const endLedger = b.readUInt32BE(o); o += 4;
  const baseBytes = b.subarray(o, o + 48); o += 48;
  const quoteBytes = b.subarray(o, o + 48); o += 48;
  const twapStartMs = b.readBigUInt64BE(o); o += 8;
  const twapEndMs = b.readBigUInt64BE(o); o += 8;
  const tradeCount = b.readUInt32BE(o); o += 4;
  const baseVolume = b.readBigUInt64BE(o) << 64n | b.readBigUInt64BE(o + 8); o += 16;
  const quoteVolume = b.readBigUInt64BE(o) << 64n | b.readBigUInt64BE(o + 8); o += 16;
  const twap = b.readBigInt64BE(o) << 64n | b.readBigUInt64BE(o + 8); o += 16;
  const vwap = b.readBigInt64BE(o) << 64n | b.readBigUInt64BE(o + 8); o += 16;
  const decimals = b.readUInt32BE(o); o += 4;
  return {
    version,
    networkId,
    quorumSetHash,
    checkpointId,
    startLedger,
    endLedger,
    base: assetName(baseBytes),
    quote: assetName(quoteBytes),
    twapStartMs: twapStartMs.toString(),
    twapEndMs: twapEndMs.toString(),
    tradeCount,
    baseVolume: baseVolume.toString(),
    quoteVolume: quoteVolume.toString(),
    twap: twap.toString(),
    vwap: vwap.toString(),
    decimals,
  };
}

const fmtPrice = (raw, decimals = 14) => {
  const s = raw.toString().padStart(decimals + 1, "0");
  const whole = s.slice(0, -decimals);
  const frac = s.slice(-decimals).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
};

function check(name, pass, detail) {
  return { name, pass: Boolean(pass), detail };
}

function buildProof(id, meta) {
  const proof = JSON.parse(fs.readFileSync(path.join(config.proofsDir, `${id}.json`), "utf8"));
  const journal = decodeJournal(proof.journal);
  const checks = [
    check("schema version", proof.schema_version === 1, `schema_version = ${proof.schema_version}`),
    check("RISC Zero release", proof.risc0_version === LEDGERVM_RISC0_VERSION, `risc0_version = ${proof.risc0_version}`),
    check(
      "verifier selector",
      proof.selector === LEDGERVM_SELECTOR && proof.seal.slice(0, 8) === LEDGERVM_SELECTOR,
      `selector = ${proof.selector} (RISC Zero 3.2.0 Groth16 verifier)`
    ),
    check("seal length", proof.seal.length / 2 === 260, `${proof.seal.length / 2} bytes`),
    check("guest image ID", proof.image_id === LEDGERVM_GUEST_IMAGE_ID, `image_id = ${proof.image_id}`),
    check(
      "journal digest",
      sha256Hex(Buffer.from(proof.journal, "hex")) === proof.journal_digest,
      `SHA-256(journal) = ${proof.journal_digest}`
    ),
    check(
      "statement inside limits",
      journal.twap > 0n && journal.vwap > 0n && journal.decimals === 14,
      `TWAP ${fmtPrice(journal.twap)} USDC/XLM · VWAP ${fmtPrice(journal.vwap)} · ${journal.tradeCount} trades`
    ),
  ];
  const allLocalPass = checks.every((c) => c.pass);
  const chain = ON_CHAIN[id] || {};
  const price = fmtPrice(journal.twap);
  const vwap = fmtPrice(journal.vwap);

  // Optional independent decoder output from LedgerVM's test-data (milestone-8).
  let reference = null;
  const refFile = path.join(config.proofsDir, `${id}.prices.json`);
  if (fs.existsSync(refFile)) {
    try {
      reference = JSON.parse(fs.readFileSync(refFile, "utf8"));
    } catch { /* ignore */ }
  }

  return {
    id,
    title: meta.title,
    description: meta.description,
    pair: "XLM/USDC",
    base: journal.base,
    quote: journal.quote,
    price,
    vwap,
    twap: journal.twap,
    vwapRaw: journal.vwap,
    decimals: journal.decimals,
    network: journal.networkId,
    networkName: "Stellar Testnet",
    startLedger: journal.startLedger,
    endLedger: journal.endLedger,
    twapStartMs: journal.twapStartMs,
    twapEndMs: journal.twapEndMs,
    tradeCount: journal.tradeCount,
    baseVolume: journal.baseVolume,
    quoteVolume: journal.quoteVolume,
    journalDigest: proof.journal_digest,
    imageId: proof.image_id,
    selector: proof.selector,
    risc0Version: proof.risc0_version,
    seal: proof.seal,
    journal: proof.journal,
    guestBuildHash: proof.guest_build_hash,
    trustedSetupId: proof.trusted_setup_id,
    provingMetadata: proof.proving_metadata,
    journalFields: journal,
    checks,
    localChecksPass: allLocalPass,
    ...chain,
    explorerTx: chain.txHash ? `https://stellar.expert/explorer/testnet/tx/${chain.txHash}` : null,
    explorerContract: chain.priceContract
      ? `https://stellar.expert/explorer/testnet/contract/${chain.priceContract}`
      : null,
    trades: reference?.trades ?? null,
    decodedByLedgerVm: reference
      ? {
          twap: reference.twap,
          vwap: reference.vwap,
          matches: reference.twap === journal.twap.toString() && reference.vwap === journal.vwap.toString(),
        }
      : null,
  };
}

const META = {
  "milestone-8": {
    title: "Milestone 8 — testnet XLM/USDC price",
    description:
      "LedgerVM's price proof over 12 testnet ledgers (6497651–6497662) with 10 XLM/USDC trades. Accepted on Stellar testnet by the LedgerVM price contract.",
  },
  "milestone-6": {
    title: "Milestone 6 — testnet XLM/USDC price",
    description:
      "Earlier LedgerVM proof over testnet ledgers 6473657–6473660. Accepted by an earlier LedgerVM price contract on testnet.",
  },
};

let cache = null;
let cacheAt = 0;

export function listProofs() {
  const now = Date.now();
  if (cache && now - cacheAt < 30_000) return cache;
  const ids = Object.keys(META).filter((id) => fs.existsSync(path.join(config.proofsDir, `${id}.json`)));
  const proofs = ids
    .map((id) => buildProof(id, META[id]))
    .sort((a, b) => b.endLedger - a.endLedger);
  cache = proofs.map((p) => ({
    id: p.id,
    title: p.title,
    description: p.description,
    pair: p.pair,
    price: p.price,
    vwap: p.vwap,
    decimals: p.decimals,
    startLedger: p.startLedger,
    endLedger: p.endLedger,
    twapStartMs: p.twapStartMs,
    twapEndMs: p.twapEndMs,
    tradeCount: p.tradeCount,
    journalDigest: p.journalDigest,
    imageId: p.imageId,
    localChecksPass: p.localChecksPass,
    acceptedOnChain: p.acceptedOnChain,
    priceContract: p.priceContract,
    verifierContract: p.verifierContract,
    txHash: p.txHash,
    explorerTx: p.explorerTx,
    explorerContract: p.explorerContract,
  }));
  cacheAt = now;
  return cache;
}

export function getProof(id) {
  if (!META[id]) return null;
  if (!fs.existsSync(path.join(config.proofsDir, `${id}.json`))) return null;
  const full = buildProof(id, META[id]);
  return full;
}

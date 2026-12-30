#!/usr/bin/env node
// One command that starts the whole LedgerLend demo:
//   backend API on http://127.0.0.1:8787  +  frontend on http://127.0.0.1:5173
// Usage: npm run demo
//        PORT=8899 WEB_PORT=5180 npm run demo
import { spawn } from "node:child_process";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORT = String(process.env.PORT || "8787");
const WEB_PORT = String(process.env.WEB_PORT || "5173");
const API_URL = process.env.VITE_API_URL || `http://127.0.0.1:${PORT}`;

const kids = [];

function portInUse(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(true));
    probe.once("listening", () => probe.close(() => resolve(false)));
    probe.listen(Number(port), "127.0.0.1");
  });
}

async function requireFreePort(port, name, envName, altHint) {
  if (await portInUse(port)) {
    console.error(`\n  ERROR: ${name} port ${port} is already in use.`);
    console.error(`  Stop the program using port ${port}, or choose another port:`);
    console.error(`    ${envName}=${altHint} npm run demo\n`);
    process.exit(1);
  }
}

function run(name, cmd, args, cwd, color, env) {
  const child = spawn(cmd, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  const prefix = `\x1b[${color}m[${name}]\x1b[0m `;
  const pipe = (stream, out) => {
    let buf = "";
    stream.on("data", (chunk) => {
      buf += chunk.toString();
      const lines = buf.split("\n");
      buf = lines.pop();
      for (const line of lines) if (line.trim()) out.write(prefix + line + "\n");
    });
  };
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on("exit", (code, signal) => {
    if (!shuttingDown) {
      process.stdout.write(`${prefix}exited (${signal || code})\n`);
      shutdown(code ?? 1);
    }
  });
  kids.push(child);
  return child;
}

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const k of kids) {
    try {
      k.kill("SIGTERM");
    } catch { /* already gone */ }
  }
  setTimeout(() => process.exit(code), 300);
}
process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

await requireFreePort(PORT, "Backend", "PORT", "8899");
await requireFreePort(WEB_PORT, "Frontend", "WEB_PORT", "5180");

console.log("\n  LedgerLend demo");
console.log("  ─────────────────────────────────────────────");
console.log(`  frontend  http://127.0.0.1:${WEB_PORT}`);
console.log(`  api       http://127.0.0.1:${PORT}`);
console.log(`  network   Stellar Testnet (press Ctrl+C to stop)\n`);

run(
  "api",
  process.execPath,
  ["src/index.js"],
  path.join(root, "backend"),
  "36",
  { ...process.env, PORT }
);
run(
  "web",
  process.execPath,
  [path.join(root, "frontend", "node_modules", "vite", "bin", "vite.js"), "--port", WEB_PORT, "--strictPort", "--host", "127.0.0.1"],
  path.join(root, "frontend"),
  "35",
  { ...process.env, VITE_API_URL: API_URL }
);

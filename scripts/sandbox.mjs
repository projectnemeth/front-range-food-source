// Local sandbox: the whole app on this Mac, against throwaway Firebase emulators filled
// with fictional families. Nothing here can reach the real database (the project ID
// starts with "demo-", which the emulators keep offline) and no real label prints:
// a pretend label printer saves each label to a file instead.
//
//   npm run sandbox          start (keeps what you did last time)
//   npm run sandbox:reset    start over from the original demo data
//
// Ctrl+C stops everything and saves the sandbox for next time.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const data = path.join(root, ".sandbox-data");
const labels = path.join(data, "labels");
const port = Number(process.env.FRFS_SANDBOX_PORT) || 3000;
const printerPort = 9109;
const secret = "sandbox-bridge-secret-not-for-production-use-0001";
const reset = process.argv.includes("--reset");

const java = "/opt/homebrew/opt/openjdk@21/bin";
const env = {
  ...process.env,
  PATH: existsSync(java) ? `${java}:${process.env.PATH}` : process.env.PATH,
  FRFS_SANDBOX: "true",
  NEXT_PUBLIC_SANDBOX: "true",
  NEXT_PUBLIC_FIREBASE_API_KEY: "sandbox-api-key",
  NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN: "demo-frfs-sandbox.firebaseapp.com",
  NEXT_PUBLIC_FIREBASE_PROJECT_ID: "demo-frfs-sandbox",
  NEXT_PUBLIC_FIREBASE_APP_ID: "1:123:web:sandbox",
  NEXT_PUBLIC_USE_EMULATORS: "true",
  FIRESTORE_EMULATOR_HOST: "127.0.0.1:8080",
  FIREBASE_AUTH_EMULATOR_HOST: "127.0.0.1:9099",
  PICKUP_HOSTED_ENABLED: "true",
  PACKING_ENABLED: "true",
  PICKUP_PRINT_PROVIDER: "bridge",
  PICKUP_PRINTER_CONFIG: JSON.stringify({ id: 1, dpi: 203, widthIn: 3, heightIn: 2 }),
  PICKUP_BRIDGE_SECRET: secret,
  CRON_SECRET: "sandbox-cron-secret-0001-local-only",
};
for (const name of [
  "FIREBASE_SERVICE_ACCOUNT_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "PICKUP_SOURCE_SPREADSHEET_ID",
  "PICKUP_GOOGLE_SERVICE_ACCOUNT_KEY",
  "PRINTNODE_API_KEY",
])
  delete env[name];

if (reset) rmSync(data, { recursive: true, force: true });
mkdirSync(labels, { recursive: true });

const children = [];
const start = (command, args, options = {}) => {
  const child = spawn(command, args, { cwd: root, env, stdio: "inherit", ...options });
  children.push(child);
  return child;
};
const bin = (name) => path.join(root, "node_modules/.bin", name);
const waitForPort = (p) =>
  new Promise((resolve, reject) => {
    const deadline = Date.now() + 90000;
    const attempt = () => {
      const socket = net.connect(p, "127.0.0.1");
      socket.on("connect", () => (socket.destroy(), resolve()));
      socket.on("error", () =>
        Date.now() > deadline ? reject(new Error(`Nothing answered on port ${p}.`)) : setTimeout(attempt, 500),
      );
    };
    attempt();
  });
const run = (command, args) =>
  new Promise((resolve, reject) =>
    start(command, args).on("exit", (code) => (code ? reject(new Error(`${path.basename(command)} failed`)) : resolve())),
  );

// A pretend Zebra: always ready, and every label it receives is saved as a .zpl file.
function fakePrinter() {
  const ready = "\x02030,0,0,1245,000,0,0,0,000,0,0,0\x03\r\n\x02000,0,0,0,0,2,4,0,00000000,1,000\x03\r\n\x021234,0\x03\r\n";
  return net
    .createServer((socket) => {
      let received = "";
      socket.on("data", (chunk) => {
        received += chunk.toString("utf8");
        if (received.trim() === "~HS") socket.write(ready);
      });
      socket.on("end", () => {
        if (received.trim() !== "~HS" && received.includes("^XA")) {
          const file = path.join(labels, `${new Date().toISOString().replace(/[:.]/g, "-")}.zpl`);
          writeFileSync(file, received);
          // ^FD fields may carry hex-escaped UTF-8 bytes (_C3_A9 and so on).
          const text = [...received.matchAll(/\^FD(.*?)\^FS/g)]
            .map((m) =>
              Buffer.from(
                m[1].replace(/_([0-9A-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16))),
                "latin1",
              ).toString("utf8"),
            )
            .join(" · ");
          console.log(`\n🏷  Sandbox label "printed": ${text}\n    saved to ${path.relative(root, file)}\n`);
        }
        socket.end();
      });
    })
    .listen(printerPort, "127.0.0.1");
}

function lanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === "IPv4" && !a.internal)
    .map((a) => a.address);
}

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  console.log("\nStopping the sandbox and saving its data…");
  for (const child of children.slice(1)) child.kill("SIGTERM");
  children[0]?.kill("SIGINT"); // the emulators save to .sandbox-data on the way out
  printer?.close();
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);

let printer;
const emulators = start(bin("firebase"), [
  "emulators:start",
  "--only", "auth,firestore",
  "--config", "firebase.sandbox.json",
  "--project", "demo-frfs-sandbox",
  ...(existsSync(path.join(data, "firebase-export-metadata.json")) ? ["--import", data] : []),
  "--export-on-exit", data,
]);
emulators.on("exit", (code) => {
  for (const child of children.slice(1)) child.kill("SIGTERM");
  process.exit(stopping ? 0 : code ?? 1);
});

try {
  await waitForPort(8080);
  await waitForPort(9099);
  await run(process.execPath, ["--import", "tsx", "scripts/sandbox-seed.ts", ...(reset ? [] : ["--if-empty"])]);
  printer = fakePrinter();
  start(bin("next"), ["dev", "--hostname", "0.0.0.0", "--port", String(port)]);
  await waitForPort(port);
  const bridgeConfig = path.join(data, "bridge-config.json");
  writeFileSync(
    bridgeConfig,
    JSON.stringify({ appUrl: `http://localhost:${port}`, secret, printerHost: "127.0.0.1", printerPort }),
  );
  start(process.execPath, ["tools/print-bridge/bridge.mjs", "--config", bridgeConfig], { stdio: "ignore" });
  const lan = lanAddresses();
  console.log(`
────────────────────────────────────────────────────────────
  FRFS SANDBOX is running (fictional data only)

  On this Mac:     http://localhost:${port}
${lan.map((a) => `  iPads/phones:    http://${a}:${port}   (same Wi-Fi)`).join("\n")}

  Admin login:     sandbox-admin@example.test
  Family logins:   family01@example.test … family24@example.test
  Password (all):  in docs/sandbox.md

  Check-in:        /pickup     Packing: /packing/manage
  Ctrl+C stops and saves. npm run sandbox:reset starts over.
────────────────────────────────────────────────────────────
`);
} catch (e) {
  console.error(e.message);
  await stop();
}

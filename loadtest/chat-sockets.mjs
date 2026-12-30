// N concurrent /chat sockets (default 1,000), one per customer, each holding its messaging-service stream open.
// Mints CUSTOMER access JWTs with the stack's JWT_ACCESS_SECRET (read from the repo .env), so no sign-ups are needed;
// the users do not exist in the database, which the chat accepts until one of them starts a conversation (not done).
// The gateway must run with WS_HANDSHAKES_PER_MINUTE above N (all sockets come from one IP; default 120/min).
//   node loadtest/chat-sockets.mjs [N] [holdSeconds]      (GATEWAY_URL, ORIGIN; see README)
import { createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(new URL("../apps/api-gateway/package.json", import.meta.url));
const { io } = require("socket.io-client");
try {
  process.loadEnvFile(new URL("../.env", import.meta.url));
} catch {
  // JWT_ACCESS_SECRET from the environment
}
const N = Number(process.argv[2] ?? 1000);
const HOLD_S = Number(process.argv[3] ?? 30);
const URL_ = `${process.env.GATEWAY_URL ?? "http://localhost:8080"}/chat`;
const ORIGIN = process.env.ORIGIN ?? "http://localhost:3000";
const secret = process.env.JWT_ACCESS_SECRET;
if (!secret) throw new Error("JWT_ACCESS_SECRET not set");

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (sub) => {
  const now = Math.floor(Date.now() / 1000);
  const u = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ sub, role: "CUSTOMER", iat: now, exp: now + 900 })}`;
  return `${u}.${createHmac("sha256", secret).update(u).digest("base64url")}`;
};

const t0 = Date.now();
const readyMs = [];
const errors = {};
let ready = 0;
let unavailable = 0;
let dropped = 0;
const sockets = [];
for (let i = 0; i < N; i++) {
  const start = Date.now();
  const s = io(URL_, { transports: ["websocket"], reconnection: false, extraHeaders: { cookie: `access_token=${jwt(randomUUID())}`, origin: ORIGIN } });
  s.once("ready", () => {
    ready++;
    readyMs.push(Date.now() - start);
  });
  s.on("unavailable", () => unavailable++);
  s.on("connect_error", (e) => (errors[e.message] = (errors[e.message] ?? 0) + 1));
  s.on("disconnect", (why) => why !== "io client disconnect" && dropped++);
  sockets.push(s);
  if (i % 100 === 99) await new Promise((r) => setTimeout(r, 200)); // ~500 handshakes/s
}

const pct = (p) => readyMs.sort((a, b) => a - b)[Math.min(readyMs.length - 1, Math.floor(readyMs.length * p))] ?? "-";
const report = (label) =>
  console.log(
    `${label}: ${ready}/${N} ready, ${sockets.filter((s) => s.connected).length} connected, refused ${JSON.stringify(errors)}, unavailable ${unavailable}, dropped ${dropped}, ready p50 ${pct(0.5)} ms p95 ${pct(0.95)} ms, rss ${Math.round(process.memoryUsage().rss / 2 ** 20)} MB, ${((Date.now() - t0) / 1000).toFixed(1)} s`,
  );
const timer = setInterval(() => report("holding"), 5000);
await new Promise((r) => setTimeout(r, HOLD_S * 1000));
clearInterval(timer);
report("final");
for (const s of sockets) s.disconnect();
process.exit(ready === N && !dropped ? 0 : 1);

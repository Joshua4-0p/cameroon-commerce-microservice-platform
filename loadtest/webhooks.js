// A burst of Campay webhooks (the route is never rate-limited). Each carries a validly signed JWT (CAMPAY_WEBHOOK_KEY of
// the stack under test, "e2e" for the fake) for an unknown reference: payment-service checks the signature, finds no
// payment and answers 404. BAD_SIGNATURE_PCT of them are forged (401). Nothing is paid, nothing reaches Campay.
// k6 run loadtest/webhooks.js   (RATE per second, DURATION, WEBHOOK_KEY, API_URL; see README)
import http from "k6/http";
import { check } from "k6";
import crypto from "k6/crypto";
import encoding from "k6/encoding";

const API = __ENV.API_URL || "http://localhost:8080/api";
const KEY = __ENV.WEBHOOK_KEY || "e2e";
const BAD = Number(__ENV.BAD_SIGNATURE_PCT || 10) / 100;

export const options = {
  scenarios: {
    burst: { executor: "constant-arrival-rate", rate: Number(__ENV.RATE || 100), timeUnit: "1s", duration: __ENV.DURATION || "20s", preAllocatedVUs: 50, maxVUs: 200 },
  },
  thresholds: { checks: ["rate>0.99"], http_req_duration: ["p(95)<1000"] },
};

const b64 = (o) => encoding.b64encode(JSON.stringify(o), "rawurl");
function sign(key) {
  const unsigned = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ exp: Math.floor(Date.now() / 1000) + 300 })}`;
  return `${unsigned}.${crypto.hmac("sha256", key, unsigned, "base64rawurl")}`;
}
const uuid = () => "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (Math.random() * 16) >> (c / 4)).toString(16));

export default function () {
  const forged = Math.random() < BAD;
  const q = `reference=${uuid()}&external_reference=${uuid()}&status=SUCCESSFUL&signature=${sign(forged ? "not-the-key" : KEY)}`;
  const r = http.get(`${API}/webhooks/campay?${q}`);
  check(r, forged ? { "forged 401": (x) => x.status === 401 } : { "unknown 404": (x) => x.status === 404 });
}

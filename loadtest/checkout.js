// Checkout: signed-in customers add one copy of an in-stock edition to the cart, check out to Douala, and (PAY=1)
// start a Mobile Money payment. Run it against the FAKE Campay only (README): never with live keys.
// k6 run loadtest/checkout.js   (USERS, ITERATIONS, PAY, API_URL; see README)
//
// Limits it respects: sign-up 20/min per IP (setup creates USERS <= 15 accounts), payment initiate 6 per user per
// 5 min (each VU pays at most PAY_MAX times), checkout 10 per user per 10 min and 3 unpaid orders per user (keep
// ITERATIONS <= 3 unless the fake approves the payments). Every order holds stock until it expires unpaid (or is paid).
import http from "k6/http";
import { check, sleep } from "k6";
import exec from "k6/execution";

const API = __ENV.API_URL || "http://localhost:8080/api";
const USERS = Math.min(Number(__ENV.USERS || 5), 15);
const PAY = __ENV.PAY === "1";
const PAY_MAX = 5;
const MIN_STOCK = Number(__ENV.MIN_STOCK || 20); // copies an edition must have available to be picked

export const options = {
  scenarios: { checkout: { executor: "per-vu-iterations", vus: USERS, iterations: Number(__ENV.ITERATIONS || 3), maxDuration: "5m" } },
  thresholds: { checks: ["rate>0.99"], "http_req_duration{step:checkout}": ["p(95)<2000"] },
};

const uuid = () => "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (Math.random() * 16) >> (c / 4)).toString(16));
const json = (cookie, extra = {}) => ({ headers: { "content-type": "application/json", "x-csrf": "1", ...(cookie && { cookie }), ...extra } });

function douala() {
  const kids = (q) => http.get(`${API}/locations${q}`).json().items;
  const region = kids(`?parentId=${kids("")[0].id}`).find((n) => n.name === "Littoral");
  const division = kids(`?parentId=${region.id}`).find((n) => n.name === "Wouri");
  const city = kids(`?parentId=${division.id}&level=CITY`).find((n) => n.name === "Douala");
  return { regionId: region.id, divisionId: division.id, cityId: city.id, quarterText: "Bonamoussadi", landmark: "Load test" };
}

export function setup() {
  const products = http.get(`${API}/products?inStock=true&pageSize=48`).json().items;
  const variants = products.flatMap((p) => p.variants.filter((v) => v.isActive !== false && v.stockAvailable > MIN_STOCK).map((v) => v.id));
  if (!variants.length) throw new Error(`no edition with more than ${MIN_STOCK} copies available: raise stock or lower MIN_STOCK`);
  const stamp = String(Date.now()).slice(-5);
  const users = [];
  for (let i = 0; i < USERS; i++) {
    const phone = `69${stamp}${String(i).padStart(2, "0")}`;
    const r = http.post(`${API}/auth/register`, JSON.stringify({ fullName: `E2E Playwright load ${stamp}-${i}`, phone, password: `load-${stamp}-${i}` }), json());
    if (r.status !== 201 && r.status !== 200) throw new Error(`register ${r.status}: ${r.body}`);
    users.push({ phone, cookie: `access_token=${r.cookies.access_token[0].value}` });
  }
  return { variants, users, address: douala() };
}

export default function ({ variants, users, address }) {
  const me = users[exec.vu.idInTest - 1];
  const variantId = variants[Math.floor(Math.random() * variants.length)];
  check(http.post(`${API}/cart/items`, JSON.stringify({ variantId, quantity: 1 }), { ...json(me.cookie), tags: { step: "cart" } }), {
    "cart 2xx": (r) => r.status < 300,
  });
  const order = http.post(
    `${API}/checkout`,
    JSON.stringify({ address: { recipientName: "Load Test", recipientPhone: me.phone, ...address } }),
    { ...json(me.cookie, { "idempotency-key": uuid() }), tags: { step: "checkout" } },
  );
  check(order, { "checkout 2xx": (r) => r.status < 300 });
  if (PAY && order.status < 300 && exec.vu.iterationInScenario < PAY_MAX) {
    const pay = http.post(`${API}/me/orders/${order.json().id}/payments`, JSON.stringify({ channel: "ORANGE_MONEY", phone: me.phone }), {
      ...json(me.cookie, { "idempotency-key": uuid() }),
      tags: { step: "pay" },
    });
    check(pay, { "initiate 2xx": (r) => r.status < 300 });
  }
  sleep(1);
}

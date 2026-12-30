// Catalog browsing: the category tree, product lists (page, filter, search), a product page, and the Next.js pages.
// k6 run loadtest/catalog.js   (VUS, DURATION, API_URL, WEB_URL; see README)
import http from "k6/http";
import { check, sleep } from "k6";

const API = __ENV.API_URL || "http://localhost:8080/api";
const WEB = __ENV.WEB_URL || "http://localhost:3000";
const VUS = Number(__ENV.VUS || 20);
const DURATION = __ENV.DURATION || "1m";

export const options = {
  stages: [
    { duration: "15s", target: VUS },
    { duration: DURATION, target: VUS },
    { duration: "10s", target: 0 },
  ],
  thresholds: {
    http_req_failed: ["rate<0.01"],
    "http_req_duration{kind:api}": ["p(95)<500"],
    "http_req_duration{kind:page}": ["p(95)<2000"],
  },
};

export function setup() {
  const page = http.get(`${API}/products?pageSize=48`).json();
  const slugs = page.items.map((p) => p.slug);
  if (!slugs.length) throw new Error("no products: seed the catalog first");
  return { slugs };
}

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const api = (path) => http.get(`${API}${path}`, { tags: { kind: "api" } });
const page = (path) => http.get(`${WEB}${path}`, { tags: { kind: "page" } });

export default function ({ slugs }) {
  const slug = pick(slugs);
  check(api("/categories"), { "categories 200": (r) => r.status === 200 });
  check(api(`/products?page=${1 + Math.floor(Math.random() * 3)}&pageSize=24`), { "list 200": (r) => r.status === 200 });
  check(api("/products?inStock=true&sort=newest"), { "filter 200": (r) => r.status === 200 });
  check(api(`/products?q=${encodeURIComponent(slug.split("-")[0])}`), { "search 200": (r) => r.status === 200 });
  check(api(`/products/${slug}`), { "product 200": (r) => r.status === 200 });
  if (__ENV.WEB !== "0") {
    check(page("/"), { "home 200": (r) => r.status === 200 });
    check(page(`/p/${slug}`), { "product page 200": (r) => r.status === 200 });
  }
  sleep(1 + Math.random() * 2);
}

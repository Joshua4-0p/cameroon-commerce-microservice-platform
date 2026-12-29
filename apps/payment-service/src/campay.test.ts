import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CAMPAY_TIMEOUT_MS, CampayClient, CampayRejected, campayConfig, verifySignature } from "./campay";

const b64 = (o: object | string) => Buffer.from(typeof o === "string" ? o : JSON.stringify(o)).toString("base64url");
const signJwt = (payload: object, key: string, header: object = { alg: "HS256", typ: "JWT" }) => {
  const body = `${b64(header)}.${b64(payload)}`;
  return `${body}.${createHmac("sha256", key).update(body).digest("base64url")}`;
};

describe("campayConfig (startup guard, R5)", () => {
  const base = { CAMPAY_BASE_URL: "https://demo.campay.net/api", CAMPAY_PERMANENT_TOKEN: "t", CAMPAY_WEBHOOK_KEY: "k" };

  it("demo URL with a test amount: charges it", () => {
    expect(campayConfig({ ...base, CAMPAY_TEST_AMOUNT_XAF: "25" })).toMatchObject({ baseUrl: "https://demo.campay.net/api", testAmountXaf: 25 });
  });
  it("REFUSES to start with a test amount against the live API", () => {
    for (const url of ["https://www.campay.net/api", "https://campay.net/api/", "https://WWW.CAMPAY.NET/api"])
      expect(() => campayConfig({ ...base, CAMPAY_BASE_URL: url, CAMPAY_TEST_AMOUNT_XAF: "25" })).toThrow(/live/);
  });
  it("live without a test amount, and a local fake with one, are fine", () => {
    expect(campayConfig({ ...base, CAMPAY_BASE_URL: "https://www.campay.net/api", CAMPAY_TEST_AMOUNT_XAF: "" }).testAmountXaf).toBeUndefined();
    expect(campayConfig({ ...base, CAMPAY_BASE_URL: "http://127.0.0.1:9999/api", CAMPAY_TEST_AMOUNT_XAF: "10" }).testAmountXaf).toBe(10);
  });
  it("refuses a test amount that is not a positive integer, and missing settings", () => {
    for (const amount of ["0", "-5", "2.5", "abc"]) expect(() => campayConfig({ ...base, CAMPAY_TEST_AMOUNT_XAF: amount })).toThrow(/CAMPAY_TEST_AMOUNT_XAF/);
    expect(() => campayConfig({ ...base, CAMPAY_BASE_URL: "" })).toThrow(/CAMPAY_BASE_URL/);
    expect(() => campayConfig({ ...base, CAMPAY_BASE_URL: "not a url" })).toThrow(/CAMPAY_BASE_URL/);
    expect(() => campayConfig({ ...base, CAMPAY_WEBHOOK_KEY: "" })).toThrow(/CAMPAY_WEBHOOK_KEY/);
    expect(() => campayConfig({ ...base, CAMPAY_PERMANENT_TOKEN: "" })).toThrow(/CAMPAY_PERMANENT_TOKEN/);
    expect(campayConfig({ ...base, CAMPAY_PERMANENT_TOKEN: "", CAMPAY_APP_USERNAME: "u", CAMPAY_APP_PASSWORD: "p" }).permanentToken).toBeUndefined();
  });
});

describe("verifySignature (webhook JWT, HS256 with CAMPAY_WEBHOOK_KEY)", () => {
  const key = "webhook-key";
  it("accepts a token signed with the key", () => expect(verifySignature(signJwt({ status: "SUCCESSFUL" }, key), key)).toBe(true));
  it("rejects another key, a tampered payload, alg none/other, garbage", () => {
    const good = signJwt({ status: "FAILED" }, key);
    const [h, , s] = good.split(".");
    expect(verifySignature(signJwt({ status: "FAILED" }, "other"), key)).toBe(false);
    expect(verifySignature(`${h}.${b64({ status: "SUCCESSFUL" })}.${s}`, key)).toBe(false);
    expect(verifySignature(signJwt({}, key, { alg: "none" }), key)).toBe(false);
    expect(verifySignature(signJwt({}, key, { alg: "HS512" }), key)).toBe(false);
    expect(verifySignature(`${b64({ alg: "none" })}.${b64({})}.`, key)).toBe(false);
    for (const bad of ["", "a.b", "a.b.c.d", "x.y.z", undefined]) expect(verifySignature(bad, key)).toBe(false);
  });

  it("refuses an expired token (exp past, 60 s leeway) and a payload that is not a JSON object", () => {
    const now = Date.parse("2026-12-16T10:00:00Z");
    const s = now / 1000;
    expect(verifySignature(signJwt({ exp: s + 30 }, key), key, now)).toBe(true);
    expect(verifySignature(signJwt({ exp: s - 30 }, key), key, now)).toBe(true); // within the leeway
    expect(verifySignature(signJwt({ exp: s - 61 }, key), key, now)).toBe(false);
    expect(verifySignature(signJwt({ iat: s - 3600 }, key), key, now)).toBe(true); // no exp: no age limit
    const raw = (payload: string) => {
      const body = `${b64({ alg: "HS256" })}.${Buffer.from(payload).toString("base64url")}`;
      return `${body}.${createHmac("sha256", key).update(body).digest("base64url")}`;
    };
    expect(verifySignature(raw("not json"), key, now)).toBe(false);
    expect(verifySignature(raw("null"), key, now)).toBe(false);
  });
});

describe("CampayClient over HTTP (a local fake Campay)", () => {
  let server: Server;
  let url = "";
  const seen: { method: string; path: string; auth?: string; body?: Record<string, unknown> }[] = [];
  let tokenCalls = 0;
  let expireTokenOnce = false;
  const read = (req: IncomingMessage) => new Promise<string>((r) => { let d = ""; req.on("data", (c) => (d += c)); req.on("end", () => r(d)); });

  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const raw = await read(req);
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined;
      seen.push({ method: req.method!, path: req.url!, auth: req.headers.authorization, body });
      const send = (code: number, o: object) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(o));
      if (req.url === "/api/token/") return send(200, { token: `tok${++tokenCalls}`, expires_in: 3600 });
      if (expireTokenOnce && req.headers.authorization === "Token tok1") { expireTokenOnce = false; return send(401, { detail: "Invalid token" }); }
      if (req.url === "/api/collect/") {
        if (body?.from === "237600000000") return send(400, { message: "ER101", detail: "Invalid phone number" });
        return send(200, { reference: "ref-1", ussd_code: "*126#", operator: "MTN" });
      }
      if (req.url === "/api/transaction/ref-1/") return send(200, { reference: "ref-1", status: "PENDING", amount: "25", currency: "XAF", external_reference: "pay-1" });
      if (req.url === "/api/transaction/boom/") return send(502, { detail: "bad gateway" });
      send(404, { message: "Not found" });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));
  beforeEach(() => { seen.length = 0; tokenCalls = 0; expireTokenOnce = false; });

  const client = (env: Record<string, string>) => new CampayClient({ CAMPAY_BASE_URL: url, CAMPAY_WEBHOOK_KEY: "k", ...env });

  it("username/password: one token for many calls (cached), renewed once on a 401", async () => {
    const c = client({ CAMPAY_APP_USERNAME: "u", CAMPAY_APP_PASSWORD: "p" });
    await c.status("ref-1");
    await c.status("ref-1");
    expect(tokenCalls).toBe(1);
    expect(seen.filter((s) => s.path !== "/api/token/").every((s) => s.auth === "Token tok1")).toBe(true);
    expect(seen[0].body).toEqual({ username: "u", password: "p" });
    expireTokenOnce = true;
    expect((await c.status("ref-1")).status).toBe("PENDING");
    expect(tokenCalls).toBe(2);
    expect(seen.at(-1)!.auth).toBe("Token tok2");
  });

  it("permanent token: no token call; collect sends an integer amount string, the phone without +, our reference", async () => {
    const c = client({ CAMPAY_PERMANENT_TOKEN: "perm" });
    expect(await c.collect({ amountXaf: 25, phone: "+237677123456", description: "Commande CMD-00001", externalReference: "pay-1" })).toEqual({
      reference: "ref-1",
      ussd_code: "*126#",
      operator: "MTN",
    });
    expect(seen).toEqual([
      { method: "POST", path: "/api/collect/", auth: "Token perm", body: { amount: "25", currency: "XAF", from: "237677123456", description: "Commande CMD-00001", external_reference: "pay-1" } },
    ]);
    expect(tokenCalls).toBe(0);
  });

  it("a 4xx is a definite refusal (CampayRejected, with Campay's message); a 5xx or network error is not", async () => {
    const c = client({ CAMPAY_PERMANENT_TOKEN: "perm" });
    const refused = await c.collect({ amountXaf: 25, phone: "+237600000000", description: "x", externalReference: "pay-2" }).catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(CampayRejected);
    expect((refused as Error).message).toMatch(/Invalid phone number/);
    const upstream = await c.status("boom").catch((e: unknown) => e);
    expect(upstream).toBeInstanceOf(Error);
    expect(upstream).not.toBeInstanceOf(CampayRejected);
    const down = await new CampayClient({ CAMPAY_BASE_URL: "http://127.0.0.1:1/api", CAMPAY_WEBHOOK_KEY: "k", CAMPAY_PERMANENT_TOKEN: "p" }).status("x").catch((e: unknown) => e);
    expect(down).toBeInstanceOf(Error);
    expect(down).not.toBeInstanceOf(CampayRejected);
  });
});

it("a Campay request gives up well before the caller's deadline: a token fetch and a call fit in 30 s with room (A-M4)", () => {
  expect(2 * CAMPAY_TIMEOUT_MS).toBeLessThanOrEqual(16_000);
});

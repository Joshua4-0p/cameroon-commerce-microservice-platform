import { createHmac, timingSafeEqual } from "node:crypto";

// Campay REST API with plain fetch (S4, R5). Docs: https://documenter.getpostman.com/view/2391374/T1LV8PVA
// demo: https://demo.campay.net/api (10-25 XAF per transaction) · live: https://www.campay.net/api

export interface CampayConfig {
  baseUrl: string;
  permanentToken?: string;
  username?: string;
  password?: string;
  webhookKey: string;
  /** Demo mode: collect this instead of the order total (R5). */
  testAmountXaf?: number;
}

type Env = Record<string, string | undefined>;

/** Reads and checks the CAMPAY_* settings; throws (the service does not start) on anything unsafe or missing. */
export function campayConfig(env: Env): CampayConfig {
  const fail = (m: string) => {
    throw new Error(`Campay configuration: ${m}`);
  };
  let host = "";
  try {
    host = new URL(env.CAMPAY_BASE_URL ?? "").hostname.toLowerCase();
  } catch {
    fail("CAMPAY_BASE_URL must be the Campay API URL, e.g. https://demo.campay.net/api");
  }
  const rawAmount = env.CAMPAY_TEST_AMOUNT_XAF?.trim();
  const testAmountXaf = rawAmount ? Number(rawAmount) : undefined;
  if (testAmountXaf !== undefined && !(Number.isInteger(testAmountXaf) && testAmountXaf > 0))
    fail("CAMPAY_TEST_AMOUNT_XAF must be a whole number of XAF (the demo accepts 10-25) or empty");
  // Any campay.net host other than the demo is the live API: a test amount there would sell books for 25 FCFA.
  if (testAmountXaf !== undefined && /(^|\.)campay\.net$/.test(host) && host !== "demo.campay.net")
    fail("CAMPAY_TEST_AMOUNT_XAF is set while CAMPAY_BASE_URL is the live API: empty it for live payments");
  if (!env.CAMPAY_WEBHOOK_KEY) fail("CAMPAY_WEBHOOK_KEY is required (webhook signatures)");
  const permanentToken = env.CAMPAY_PERMANENT_TOKEN || undefined;
  if (!permanentToken && !(env.CAMPAY_APP_USERNAME && env.CAMPAY_APP_PASSWORD))
    fail("set CAMPAY_PERMANENT_TOKEN, or CAMPAY_APP_USERNAME and CAMPAY_APP_PASSWORD");
  return {
    baseUrl: env.CAMPAY_BASE_URL!.replace(/\/+$/, ""),
    permanentToken,
    username: env.CAMPAY_APP_USERNAME,
    password: env.CAMPAY_APP_PASSWORD,
    webhookKey: env.CAMPAY_WEBHOOK_KEY!,
    testAmountXaf,
  };
}

/** Clock skew allowed on the JWT's `exp`. */
const EXP_LEEWAY_SECONDS = 60;

/**
 * The webhook's `signature`: a JWT signed by Campay with the webhook key, HS256 only (no "none", no other algorithm).
 * Its claims are undocumented: like any JWT library, an `exp` claim, when present, must not be past.
 */
export function verifySignature(jwt: string | undefined, key: string, now = Date.now()): boolean {
  const parts = jwt?.split(".") ?? [];
  if (parts.length !== 3) return false;
  const [header, payload, sig] = parts;
  const expected = createHmac("sha256", key).update(`${header}.${payload}`).digest();
  const given = Buffer.from(sig, "base64url");
  if (!(given.length === expected.length && timingSafeEqual(given, expected))) return false;
  try {
    if ((JSON.parse(Buffer.from(header, "base64url").toString()) as { alg?: unknown }).alg !== "HS256") return false;
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as { exp?: unknown } | null;
    if (typeof claims !== "object" || claims === null) return false;
    return typeof claims.exp !== "number" || claims.exp + EXP_LEEWAY_SECONDS > now / 1000;
  } catch {
    return false;
  }
}

/** Campay answered 4xx: the request was refused for good (bad phone, unsupported operator, amount...). */
export class CampayRejected extends Error {}

/** GET /transaction/{reference}/ (fields we use; amount is a string such as "25" or "25.00"). */
export interface CampayTransaction {
  reference: string;
  status: string; // PENDING | SUCCESSFUL | FAILED
  amount: string | number;
  currency: string;
  external_reference?: string | null;
  operator?: string;
  reason?: string | null;
}
export interface CampayCollect {
  reference: string;
  ussd_code?: string;
  operator?: string;
}

/**
 * Per Campay request. initiate may chain a token fetch and collect (and a status check per waiting attempt), the webhook
 * a token fetch and a status check: two calls must fit well inside the gateway's PAYMENT_CALL_DEADLINE_MS (30 s).
 */
export const CAMPAY_TIMEOUT_MS = 8_000;

export class CampayClient {
  readonly config: CampayConfig;
  private token?: { value: string; until: number };

  constructor(env: Env) {
    this.config = campayConfig(env);
  }

  /** Asks the payer's phone for `amountXaf`. external_reference = our payment id (Campay is idempotent on it). */
  collect(r: { amountXaf: number; phone: string; description: string; externalReference: string }) {
    return this.call<CampayCollect>("/collect/", {
      amount: String(r.amountXaf),
      currency: "XAF",
      from: r.phone.replace(/^\+/, ""),
      description: r.description,
      external_reference: r.externalReference,
    });
  }

  status(reference: string) {
    return this.call<CampayTransaction>(`/transaction/${encodeURIComponent(reference)}/`);
  }

  private async call<T>(path: string, body?: object, retried = false): Promise<T> {
    const res = await fetch(`${this.config.baseUrl}${path}`, {
      method: body ? "POST" : "GET",
      headers: { authorization: `Token ${await this.auth()}`, "content-type": "application/json" },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(CAMPAY_TIMEOUT_MS),
    });
    if (res.status === 401 && !this.config.permanentToken && !retried) {
      this.token = undefined; // expired early or revoked: one fresh token
      return this.call<T>(path, body, true);
    }
    return this.json<T>(res, path);
  }

  /** The permanent token, else a token from username/password, cached until a minute before it expires. */
  private async auth(): Promise<string> {
    if (this.config.permanentToken) return this.config.permanentToken;
    if (this.token && this.token.until > Date.now()) return this.token.value;
    const res = await fetch(`${this.config.baseUrl}/token/`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: this.config.username, password: this.config.password }),
      signal: AbortSignal.timeout(CAMPAY_TIMEOUT_MS),
    });
    const { token, expires_in } = await this.json<{ token: string; expires_in?: number }>(res, "/token/");
    this.token = { value: token, until: Date.now() + Math.max((expires_in ?? 3600) - 60, 30) * 1000 };
    return token;
  }

  private async json<T>(res: Response, path: string): Promise<T> {
    const text = await res.text();
    if (res.ok) return JSON.parse(text) as T;
    // Campay's error bodies: {message}, {detail}, {non_field_errors: [...]}. Never contains our credentials.
    const message = `Campay ${path.replace(/\/transaction\/[^/]+/, "/transaction/…")} ${res.status}: ${text.slice(0, 200)}`;
    throw res.status >= 400 && res.status < 500 && res.status !== 401 && res.status !== 429 ? new CampayRejected(message) : new Error(message);
  }
}

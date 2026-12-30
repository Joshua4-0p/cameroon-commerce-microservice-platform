import type { PaymentView } from "@repo/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiRequestError } from "./api";
import { canStart, channelFor, clockSkew, failureKey, LATE_CHECK_MS, nextPoll, paymentScreen, paymentStarter, pollEvery, pushedPayment, remaining, startError } from "./payment";

const view = (over: Partial<PaymentView> = {}): PaymentView => ({
  id: "pay-1",
  orderId: "order-1",
  channel: "MTN_MOMO",
  status: "PENDING",
  amountXaf: 8000,
  chargedXaf: 25,
  testMode: true,
  payerPhone: "+237677123456",
  ussdCode: "*126#",
  expiresAt: "2026-12-16T12:05:00.000Z",
  createdAt: "2026-12-16T12:00:00.000Z",
  needsRefund: false,
  orderPaid: false,
  ...over,
});
const err = (status: number, body: Record<string, unknown> = {}) =>
  new ApiRequestError(status, { statusCode: status, message: "x", error: "X", ...body } as ApiRequestError["body"]);

describe("payment screen (U5)", () => {
  it.each([
    [null, "form"],
    [{ status: "PENDING", orderPaid: false, needsRefund: false }, "waiting"],
    [{ status: "SUCCESSFUL", orderPaid: false, needsRefund: false }, "confirming"], // the order is not PAID yet: keep polling
    [{ status: "SUCCESSFUL", orderPaid: true, needsRefund: false }, "success"],
    [{ status: "FAILED", orderPaid: false, needsRefund: false }, "failed"],
    [{ status: "EXPIRED", orderPaid: false, needsRefund: false }, "expired"],
    [{ status: "SUCCESSFUL", orderPaid: false, needsRefund: true }, "refund"], // late, no copies left / paid twice
    [{ status: "FAILED", orderPaid: false, needsRefund: true }, "refund"], // wrong amount taken
  ] as const)("%j -> %s", (p, screen) => {
    expect(paymentScreen(p)).toBe(screen);
  });

  it("polls while the outcome is open (an EXPIRED attempt can still succeed late: slower); a new attempt only after none, FAILED or EXPIRED", () => {
    expect(Object.fromEntries(["form", "waiting", "confirming", "success", "refund", "failed", "expired"].map((s) => [s, pollEvery(s as never)]))).toEqual({
      form: null,
      waiting: 3000,
      confirming: 3000,
      success: null,
      refund: null,
      failed: null,
      expired: 15000,
    });
    expect([null, view(), view({ status: "SUCCESSFUL" }), view({ status: "FAILED" }), view({ status: "EXPIRED" })].map(canStart)).toEqual([
      true,
      false,
      false,
      true,
      true,
    ]);
  });
});

it("F05: the payer's number pre-selects its operator; an unknown prefix keeps the customer's choice", () => {
  expect(channelFor("677123456", null)).toBe("MTN_MOMO");
  expect(channelFor("699123456", "MTN_MOMO")).toBe("ORANGE_MONEY");
  expect(channelFor("655123456", null)).toBe("ORANGE_MONEY");
  expect(channelFor("650123456", "ORANGE_MONEY")).toBe("MTN_MOMO");
  expect(channelFor("62212345", "ORANGE_MONEY")).toBe("ORANGE_MONEY"); // incomplete: keep
  expect(channelFor("222123456", null)).toBeNull(); // landline: the customer chooses
});

it("next status request: stops for good 15 min after an expired attempt's wait (the backend's re-check window); backs off while requests fail", () => {
  const end = "2026-12-16T12:05:00.000Z";
  const at = (iso: string) => Date.parse(iso);
  expect(nextPoll("expired", end, at("2026-12-16T12:05:01.000Z"))).toBe(15_000);
  expect(nextPoll("expired", end, at(end) + LATE_CHECK_MS - 1)).toBe(15_000);
  expect(nextPoll("expired", end, at(end) + LATE_CHECK_MS)).toBeNull();
  expect(nextPoll("waiting", end, at("2026-12-16T13:00:00.000Z"))).toBe(3000); // late answer from the poller: keep asking
  expect(nextPoll("failed", end, at("2026-12-16T12:00:00.000Z"))).toBeNull();
  expect([0, 1, 2, 3, 4, 10].map((n) => nextPoll("waiting", end, at(end), n))).toEqual([3000, 6000, 12_000, 24_000, 30_000, 30_000]);
  expect(nextPoll("expired", end, at(end), 1)).toBe(30_000);
});

it("push vs poll (Phase 7): while /me is connected polling is the fallback (15 s, 30 s once expired); 3 s again once it drops", () => {
  const end = "2026-12-16T12:05:00.000Z";
  const now = Date.parse(end);
  const pushed = true;
  expect(nextPoll("waiting", end, now, 0, pushed)).toBe(15_000);
  expect(nextPoll("confirming", end, now, 0, pushed)).toBe(15_000);
  expect(nextPoll("expired", end, now + 1000, 0, pushed)).toBe(30_000);
  expect(nextPoll("expired", end, now + LATE_CHECK_MS, 0, pushed)).toBeNull(); // the window still ends
  expect(nextPoll("failed", end, now, 0, pushed)).toBeNull();
  expect(nextPoll("waiting", end, now, 1, pushed)).toBe(30_000); // backoff capped as before
  expect(nextPoll("waiting", end, now, 0, false)).toBe(3000);
});

it("a pushed attempt: the shown one takes its new state; another attempt only when it succeeded (an old one approved late, T6b-review m4)", () => {
  const shown: Pick<PaymentView, "id" | "status"> = { id: "b", status: "PENDING" };
  expect(pushedPayment(shown, { id: "b", status: "FAILED" })).toEqual({ id: "b", status: "FAILED" });
  expect(pushedPayment(shown, { id: "a", status: "SUCCESSFUL" })).toEqual({ id: "a", status: "SUCCESSFUL" });
  expect(pushedPayment(shown, { id: "a", status: "EXPIRED" })).toBe(shown); // a stale failure of an older attempt
  expect(pushedPayment(shown, { id: "a", status: "FAILED" })).toBe(shown);
  expect(pushedPayment(null, { id: "c", status: "PENDING" })).toEqual({ id: "c", status: "PENDING" }); // started in another tab
});

it("clock skew: a phone clock off by a minute or more is corrected with the server's; less is page-load latency", () => {
  expect(clockSkew(1_000_000, 1_000_000 - 3_600_000)).toBe(3_600_000); // phone an hour behind
  expect(clockSkew(1_000_000, 1_000_000 + 300_000)).toBe(-300_000); // phone 5 min ahead
  expect(clockSkew(1_000_000, 1_000_000 + 8_000)).toBe(0);
});

it("countdown to the end of the wait, then null (the poll brings the outcome)", () => {
  const end = "2026-12-16T12:05:00.000Z";
  expect(remaining(end, Date.parse("2026-12-16T12:00:00.000Z"))).toBe("5:00");
  expect(remaining(end, Date.parse("2026-12-16T12:04:55.200Z"))).toBe("0:05");
  expect(remaining(end, Date.parse("2026-12-16T12:05:00.000Z"))).toBeNull();
});

it("start errors: retry (same key), resume the waiting attempt, re-read the order, or say what is wrong", () => {
  expect(startError(new TypeError("Failed to fetch"))).toEqual({ do: "retry", key: "network" });
  expect(startError(err(503))).toEqual({ do: "retry", key: "busy" });
  expect(startError(err(504))).toEqual({ do: "retry", key: "busy" });
  expect(startError(err(429))).toEqual({ do: "retry", key: "tooMany" });
  expect(startError(err(409, { error: "PAYMENT_PENDING", paymentId: "pay-0" }))).toEqual({ do: "resume", paymentId: "pay-0" });
  expect(startError(err(409, { error: "ALREADY_PAID" }))).toEqual({ do: "latest" });
  expect(startError(err(409, { error: "ORDER_NOT_PAYABLE", status: "EXPIRED" }))).toEqual({ do: "reload" });
  expect(startError(err(404))).toEqual({ do: "reload" });
  expect(startError(err(400, { error: "INVALID_ARGUMENT" }))).toEqual({ do: "show", key: "phone" });
  expect(startError(err(500))).toEqual({ do: "show", key: "generic" });
});

describe("payment attempts: one Idempotency-Key per attempt", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());
  const reply = (status: number, body: unknown) => async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const sent = () => fetchMock.mock.calls.map(([url, init]) => ({ url: String(url), key: init.headers["idempotency-key"], body: JSON.parse(init.body) }));

  it("a retry after a network error or a 503 reuses the key; any answer ends the attempt", async () => {
    let n = 0;
    const start = paymentStarter("order-1", () => `key-${++n}`);
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await start("MTN_MOMO", "677123456")).toEqual({ error: { do: "retry", key: "network" } });
    fetchMock.mockImplementationOnce(reply(503, { statusCode: 503, message: "down", error: "UNAVAILABLE" }));
    expect(await start("MTN_MOMO", "677123456")).toEqual({ error: { do: "retry", key: "busy" } });
    fetchMock.mockImplementationOnce(reply(201, view({ status: "FAILED", failureReason: "Customer declined" })));
    expect(await start("MTN_MOMO", "677123456")).toMatchObject({ payment: { status: "FAILED" } });
    // FAILED: "Pay" again is a new attempt, even with the same number
    fetchMock.mockImplementationOnce(reply(201, view()));
    expect(await start("MTN_MOMO", "677123456")).toMatchObject({ payment: { status: "PENDING" } });
    expect(sent().map((c) => c.key)).toEqual(["key-1", "key-1", "key-1", "key-2"]);
    expect(sent()[0]).toEqual({ url: expect.stringMatching(/\/me\/orders\/order-1\/payments$/), key: "key-1", body: { channel: "MTN_MOMO", phone: "677123456" } });
  });

  it("another number or operator is another attempt; a refusal (409, 400) ends it too", async () => {
    let n = 0;
    const start = paymentStarter("order-1", () => `key-${++n}`);
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await start("MTN_MOMO", "677123456");
    fetchMock.mockImplementationOnce(reply(409, { statusCode: 409, message: "waiting", error: "PAYMENT_PENDING", paymentId: "pay-0" }));
    expect(await start("ORANGE_MONEY", "699123456")).toEqual({ error: { do: "resume", paymentId: "pay-0" } }); // the first one did land
    fetchMock.mockImplementationOnce(reply(400, { statusCode: 400, message: "phone", error: "INVALID_ARGUMENT" }));
    await start("ORANGE_MONEY", "699123456");
    fetchMock.mockImplementationOnce(reply(201, view({ channel: "ORANGE_MONEY" })));
    await start("ORANGE_MONEY", "699123456");
    expect(sent().map((c) => c.key)).toEqual(["key-1", "key-2", "key-3", "key-4"]);
  });
});

describe("failureKey (B-M13): Campay's or the service's English reason -> a localised staff message", () => {
  it.each([
    ["Not approved in time", "expired"],
    ["Payment provider unavailable", "unavailable"],
    ["Amount mismatch", "amount"],
    ["Invalid phone number: 6xx", "phone"],
    ["Customer declined", "declined"],
    ["Declined", "declined"],
    ["TESTING", "other"],
  ])("%s -> %s", (reason, key) => expect(failureKey(reason)).toBe(key));
});

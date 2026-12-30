import { describe, expect, it } from "vitest";
import { backoffSeconds, canApply, judge, resendDelaySeconds, type Verdict } from "./payments";

describe("judge: Campay's re-queried answer -> verdict (R5 amount rule)", () => {
  const p = { chargedXaf: 25 };
  it("success only for exactly chargedXaf in XAF", () => {
    expect(judge(p, { status: "SUCCESSFUL", amount: "25", currency: "XAF" })).toEqual({ status: "SUCCESSFUL" });
    expect(judge(p, { status: "SUCCESSFUL", amount: "25.00", currency: "XAF" })).toEqual({ status: "SUCCESSFUL" });
    expect(judge(p, { status: "SUCCESSFUL", amount: 25, currency: "XAF" })).toEqual({ status: "SUCCESSFUL" });
  });
  it("money taken for another amount or currency: FAILED + refund", () => {
    for (const [amount, currency] of [["20", "XAF"], ["13500", "XAF"], ["25", "EUR"], ["", "XAF"]])
      expect(judge(p, { status: "SUCCESSFUL", amount, currency })).toMatchObject({ status: "FAILED", reason: "Amount mismatch", refund: expect.stringMatching(/expected 25 XAF/) as string });
  });
  it("sandbox test numbers report 0.00 on success: accepted on demo.campay.net only", () => {
    expect(judge(p, { status: "SUCCESSFUL", amount: "0.00", currency: "XAF" }, true)).toEqual({ status: "SUCCESSFUL" });
    expect(judge(p, { status: "SUCCESSFUL", amount: "0.00", currency: "XAF" })).toMatchObject({ status: "FAILED", reason: "Amount mismatch" });
    expect(judge(p, { status: "SUCCESSFUL", amount: 0, currency: "XAF" }, true)).toEqual({ status: "SUCCESSFUL" });
    for (const amount of ["", " ", null, "abc"]) // Number() of these is 0 or NaN: never a sandbox success
      expect(judge(p, { status: "SUCCESSFUL", amount: amount as string, currency: "XAF" }, true)).toMatchObject({ status: "FAILED", reason: "Amount mismatch" });
    expect(judge(p, { status: "SUCCESSFUL", amount: "20", currency: "XAF" }, true)).toMatchObject({ status: "FAILED", reason: "Amount mismatch" });
  });
  it("FAILED keeps Campay's reason; anything else is still pending", () => {
    expect(judge(p, { status: "FAILED", amount: "25", currency: "XAF", reason: "Insufficient funds" })).toEqual({ status: "FAILED", reason: "Insufficient funds" });
    expect(judge(p, { status: "FAILED", amount: "25", currency: "XAF", reason: null })).toEqual({ status: "FAILED", reason: "Declined" });
    expect(judge(p, { status: "PENDING", amount: "25", currency: "XAF" })).toEqual({ status: "PENDING" });
    expect(judge(p, { status: "WEIRD", amount: "25", currency: "XAF" })).toEqual({ status: "PENDING" });
  });
});

describe("canApply: the payment state machine (G4)", () => {
  const S: Verdict = { status: "SUCCESSFUL" };
  const F: Verdict = { status: "FAILED", reason: "x" };
  const R: Verdict = { status: "FAILED", reason: "x", refund: "y" };
  const E: Verdict = { status: "EXPIRED", reason: "x" };
  const P: Verdict = { status: "PENDING" };
  // [from, needsRefund, verdict, allowed]
  const table: [string, boolean, Verdict, boolean][] = [
    ["PENDING", false, S, true],
    ["PENDING", false, F, true],
    ["PENDING", false, R, true],
    ["PENDING", false, E, true],
    ["PENDING", false, P, false],
    ["FAILED", false, S, true], // late success after a lost collect reply
    ["EXPIRED", false, S, true], // late success after the wait (G5)
    ["FAILED", false, F, false],
    ["FAILED", false, E, false],
    ["EXPIRED", false, F, false],
    ["EXPIRED", false, E, false],
    ["FAILED", false, R, true], // wrong amount taken later: flag it
    ["EXPIRED", false, R, true],
    ["FAILED", true, R, false], // flagged once
    ["SUCCESSFUL", false, S, false], // final: a replay changes nothing
    ["SUCCESSFUL", false, F, false],
    ["SUCCESSFUL", false, R, false],
    ["SUCCESSFUL", false, E, false],
    ["SUCCESSFUL", true, S, false],
  ];
  it.each(table)("%s (refund flagged %s) + %o -> %s", (from, needsRefund, v, allowed) =>
    expect(canApply({ status: from as "PENDING", needsRefund }, v)).toBe(allowed),
  );
});

it("polling backs off 5, 10, 20, then every 30 s", () => {
  expect([0, 1, 2, 3, 4, 10].map(backoffSeconds)).toEqual([5, 10, 20, 30, 30, 30]);
  // payment.succeeded re-sends while the order is not confirmed PAID: 5 min doubling, capped at a day (T7a m1).
  expect([0, 1, 2, 8, 9, 50].map(resendDelaySeconds)).toEqual([300, 600, 1200, 76_800, 86_400, 86_400]);
});

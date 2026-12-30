import { describe, expect, it } from "vitest";
import { guessChannel } from "./constants";
import { initiatePaymentSchema } from "./payments";

describe("guessChannel (F05)", () => {
  it.each([
    ["677123456", "MTN_MOMO"],
    ["+237 650 12 34 56", "MTN_MOMO"],
    ["237680123456", "MTN_MOMO"],
    ["699123456", "ORANGE_MONEY"],
    ["6 55 12 34 56", "ORANGE_MONEY"],
    ["686123456", "ORANGE_MONEY"],
    ["640123456", "ORANGE_MONEY"],
  ])("%s -> %s", (phone, channel) => expect(guessChannel(phone)).toBe(channel));

  it.each(["662123456", "222123456", "67712345", "", "+33 6 12 34 56 78"])("%s -> no guess", (phone) => expect(guessChannel(phone)).toBeUndefined());
});

describe("initiatePaymentSchema", () => {
  it("normalises the payer phone to E.164", () => {
    expect(initiatePaymentSchema.parse({ channel: "MTN_MOMO", phone: "6 77 12 34 56" })).toEqual({ channel: "MTN_MOMO", phone: "+237677123456" });
  });
  it("rejects an unknown operator and a bad phone", () => {
    expect(initiatePaymentSchema.safeParse({ channel: "PAYPAL", phone: "677123456" }).success).toBe(false);
    expect(initiatePaymentSchema.safeParse({ channel: "ORANGE_MONEY", phone: "12345" }).success).toBe(false);
  });
});

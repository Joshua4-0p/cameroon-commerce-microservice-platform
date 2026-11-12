import { describe, expect, it } from "vitest";
import { formatXaf } from "./format";

const plain = (s: string) => s.replaceAll(" ", " ");

describe("formatXaf", () => {
  it.each([
    [0, "0 FCFA"],
    [25, "25 FCFA"],
    [500, "500 FCFA"],
    [1000, "1 000 FCFA"],
    [12500, "12 500 FCFA"],
    [1234567, "1 234 567 FCFA"],
    [-12500, "-12 500 FCFA"],
  ])("%i -> %s", (amount, expected) => {
    expect(plain(formatXaf(amount))).toBe(expected);
  });

  it("uses non-breaking spaces so a price never wraps", () => {
    expect(formatXaf(12500)).toBe("12 500 FCFA");
  });

  it("rejects non-integer amounts (money is integer XAF end to end)", () => {
    expect(() => formatXaf(12.5)).toThrow(RangeError);
    expect(() => formatXaf(Number.NaN)).toThrow(RangeError);
  });
});

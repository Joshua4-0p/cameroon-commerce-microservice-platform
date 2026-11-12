import { phoneSchema } from "@repo/contracts";
import { describe, expect, it } from "vitest";
import { formatPhone, phoneDigits } from "./phone";

describe("phone input normalisation (U3)", () => {
  it.each([
    ["671234567", "671234567"],
    ["6 71 23 45 67", "671234567"],
    ["+237 671 234 567", "671234567"],
    ["237671234567", "671234567"],
    ["6-71.23 45 67", "671234567"],
    ["67123456789", "671234567"], // capped at 9
    ["abc", ""],
  ])("%s -> %s", (raw, digits) => expect(phoneDigits(raw)).toBe(digits));

  it("formats the way numbers are written in Cameroon", () => {
    expect(formatPhone("671234567")).toBe("6 71 23 45 67");
    expect(formatPhone("6712")).toBe("6 71 2");
    expect(formatPhone("")).toBe("");
  });

  it("produces what the shared schema accepts as E.164", () => {
    expect(phoneSchema.parse(phoneDigits("+237 6 71 23 45 67"))).toBe("+237671234567");
    expect(phoneSchema.safeParse(phoneDigits("6712345")).success).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { inviteStaffSchema, loginSchema, phoneSchema, registerSchema, updateStaffSchema } from "./auth";

describe("phoneSchema (U3)", () => {
  it.each(["671234567", "6 71 23 45 67", "237671234567", "+237 671 234 567", "+237-671.234.567"])(
    "normalises %s to E.164",
    (input) => expect(phoneSchema.parse(input)).toBe("+237671234567"),
  );

  it.each(["", "67123456", "6712345678", "+33612345678", "+2376712345", "abcdefghi", "+237 6712345678"])(
    "rejects %s",
    (input) => expect(phoneSchema.safeParse(input).success).toBe(false),
  );
});

describe("registerSchema", () => {
  const valid = { phone: "671234567", password: "secret123", fullName: " Awa Nkemelu " };

  it("normalises fields and defaults locale to fr", () => {
    expect(registerSchema.parse({ ...valid, email: " Awa@Example.CM " })).toEqual({
      phone: "+237671234567",
      email: "awa@example.cm",
      password: "secret123",
      fullName: "Awa Nkemelu",
      locale: "fr",
    });
  });

  it("treats an empty email as absent", () => {
    expect(registerSchema.parse({ ...valid, email: "" }).email).toBeUndefined();
  });

  it.each([
    ["short password", { password: "short" }],
    ["bad email", { email: "not-an-email" }],
    ["missing name", { fullName: "  " }],
    ["unknown locale", { locale: "de" }],
    ["bad phone", { phone: "12345" }],
  ])("rejects %s", (_name, patch) => {
    expect(registerSchema.safeParse({ ...valid, ...patch }).success).toBe(false);
  });
});

describe("loginSchema", () => {
  it("normalises a phone identifier", () => {
    expect(loginSchema.parse({ identifier: "6 71 23 45 67", password: "x" }).identifier).toBe("+237671234567");
  });
  it("lower-cases an email identifier", () => {
    expect(loginSchema.parse({ identifier: "Awa@Example.CM", password: "x" }).identifier).toBe("awa@example.cm");
  });
  it("requires both fields", () => {
    expect(loginSchema.safeParse({ identifier: "", password: "x" }).success).toBe(false);
    expect(loginSchema.safeParse({ identifier: "671234567", password: "" }).success).toBe(false);
  });
});

describe("staff schemas", () => {
  it("only allows staff roles on invite", () => {
    const base = { phone: "699000000", fullName: "Clerk" };
    expect(inviteStaffSchema.safeParse({ ...base, role: "INVENTORY_MANAGER" }).success).toBe(true);
    expect(inviteStaffSchema.safeParse({ ...base, role: "CUSTOMER" }).success).toBe(false);
  });
  it("requires at least one change on update", () => {
    expect(updateStaffSchema.safeParse({}).success).toBe(false);
    expect(updateStaffSchema.safeParse({ isActive: false }).success).toBe(true);
  });
});

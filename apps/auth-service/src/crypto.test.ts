import { describe, expect, it } from "vitest";
import { DUMMY_HASH, hashPassword, temporaryPassword, ttlSeconds, verifyPassword } from "./crypto";

describe("password hashing (argon2id)", () => {
  it("hashes to a salted PHC string and verifies", async () => {
    const hash = await hashPassword("correct horse");
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(await hashPassword("correct horse")).not.toBe(hash); // random salt
    expect(await verifyPassword(hash, "correct horse")).toBe(true);
    expect(await verifyPassword(hash, "wrong horse")).toBe(false);
  });

  it("rejects malformed hashes and never matches the dummy hash", async () => {
    expect(await verifyPassword("plaintext", "plaintext")).toBe(false);
    expect(await verifyPassword(DUMMY_HASH, "")).toBe(false);
  });

  it("temporary passwords are 12 unambiguous chars", () => {
    const p = temporaryPassword();
    expect(p).toMatch(/^[a-km-zA-HJ-NP-Z2-9]{12}$/);
    expect(temporaryPassword()).not.toBe(p);
  });
});

describe("ttlSeconds", () => {
  it("parses s/m/h/d", () => {
    expect(ttlSeconds("15m")).toBe(900);
    expect(ttlSeconds("30d")).toBe(2_592_000);
    expect(ttlSeconds("1h")).toBe(3600);
    expect(ttlSeconds("45s")).toBe(45);
    expect(() => ttlSeconds("15 minutes")).toThrow();
  });
});

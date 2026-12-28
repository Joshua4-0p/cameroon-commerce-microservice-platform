import { describe, expect, it } from "vitest";
import { withVerifiedTls } from "./index";

describe("withVerifiedTls (X4)", () => {
  it("a remote URL without sslmode or with require gets verify-full; other choices and localhost stay", () => {
    expect(withVerifiedTls("postgresql://u:p@ep-x-pooler.eu-central-1.aws.neon.tech/db?sslmode=require&channel_binding=require")).toBe(
      "postgresql://u:p@ep-x-pooler.eu-central-1.aws.neon.tech/db?sslmode=verify-full&channel_binding=require",
    );
    expect(withVerifiedTls("postgresql://u:p@db.example.com/db")).toBe("postgresql://u:p@db.example.com/db?sslmode=verify-full");
    expect(withVerifiedTls("postgresql://u:p@db.example.com/db?sslmode=verify-ca")).toBe("postgresql://u:p@db.example.com/db?sslmode=verify-ca");
    expect(withVerifiedTls("postgresql://u:p@localhost:5432/db")).toBe("postgresql://u:p@localhost:5432/db");
    expect(withVerifiedTls("postgresql://u:p@db.example.com/db?sslmode=disable")).toBe("postgresql://u:p@db.example.com/db?sslmode=disable");
  });
});

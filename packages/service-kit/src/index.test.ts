import { describe, expect, it, vi } from "vitest";
import { healthDeps } from "./health-deps";
import { probeHealth, requireEnv } from "./index";
import { PrismaService } from "./prisma";

describe("requireEnv (startup configuration check)", () => {
  it("names every missing variable; prodOnly ones only when NODE_ENV=production", () => {
    expect(() => requireEnv(["A", "B"], ["R"], { A: "x" })).toThrow("Missing configuration: B");
    expect(() => requireEnv(["A"], ["R"], { A: "x" })).not.toThrow(); // dev: Redis/RabbitMQ default to localhost
    expect(() => requireEnv(["A"], ["R", "S"], { A: "x", NODE_ENV: "production" })).toThrow("Missing configuration: R, S");
    expect(() => requireEnv(["A"], ["R"], { A: "", R: "y", NODE_ENV: "production" })).toThrow("Missing configuration: A");
  });
});

describe("probeHealth (gRPC readiness)", () => {
  const db = (ok: boolean) => ({ db: { $queryRaw: () => (ok ? Promise.resolve([{ "?column?": 1 }]) : Promise.reject(new Error("P1001"))) } }) as never;
  const broker = (ready: boolean) => ({ conn: { ready } }) as never;
  it("SERVING only while the database answers and the broker connection is up; a dependency the service lacks counts as up", async () => {
    expect(await probeHealth({ prisma: db(true), rabbit: broker(true) })).toBe("SERVING");
    expect(await probeHealth({ prisma: db(false), rabbit: broker(true) })).toBe("NOT_SERVING");
    expect(await probeHealth({ prisma: db(true), rabbit: broker(false) })).toBe("NOT_SERVING");
    expect(await probeHealth({ prisma: db(true) })).toBe("SERVING");
  });

  it("a PrismaService registers itself for the probe (no app.get: auth and messaging have no Rabbit to look up)", () => {
    expect(healthDeps.rabbit).toBeUndefined();
    vi.stubEnv("DATABASE_URL", "postgresql://u:p@127.0.0.1:1/db"); // never connected to: CI's unit tests have no database
    const prisma = new PrismaService();
    vi.unstubAllEnvs();
    expect(healthDeps.prisma).toBe(prisma);
  });
});

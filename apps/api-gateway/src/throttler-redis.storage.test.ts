import { createClient } from "redis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RedisThrottlerStorage, UserThrottlerGuard } from "./throttler-redis.storage";

const url = process.env.REDIS_URL ?? "redis://localhost:6380";

describe("RedisThrottlerStorage", () => {
  const storage = new RedisThrottlerStorage(url);
  let redisUp = false;
  beforeAll(async () => {
    redisUp = await createClient({ url, socket: { connectTimeout: 1000, reconnectStrategy: false } })
      .on("error", () => {})
      .connect()
      .then((c) => c.quit().then(() => true))
      .catch(() => false);
  });
  afterAll(() => storage.onModuleDestroy());

  it("counts hits per key in a window and blocks over the limit", async (ctx) => {
    if (!redisUp) return ctx.skip(); // no Redis here (CI has none yet)
    const key = `test-${Date.now()}-${Math.random()}`;
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await storage.increment(key, 2000, 3, 2000, "default"));
    expect(results.map((r) => r.totalHits)).toEqual([1, 2, 3, 4]);
    expect(results.map((r) => r.isBlocked)).toEqual([false, false, false, true]);
    expect(results[3].timeToBlockExpire).toBeGreaterThan(0);
    expect(results[3].timeToExpire).toBeLessThanOrEqual(2);
    // other keys are independent
    expect((await storage.increment(`${key}-other`, 2000, 3, 2000, "default")).totalHits).toBe(1);
  });

  it("with Redis down, increments fail fast and connection errors do not crash the process", async () => {
    const down = new RedisThrottlerStorage("redis://127.0.0.1:1");
    try {
      const t0 = Date.now();
      await expect(down.increment("k", 1000, 1, 1000, "default")).rejects.toThrow();
      await new Promise((r) => setTimeout(r, 300)); // reconnect attempts emit "error" events meanwhile
      await expect(down.increment("k", 1000, 1, 1000, "default")).rejects.toThrow();
      expect(Date.now() - t0).toBeLessThan(2000);
    } finally {
      down.onModuleDestroy();
    }
  });
});

describe("UserThrottlerGuard tracker", () => {
  it("the signed-in user, else the IP with IPv6 cut to its /64 (one host cannot rotate within it)", async () => {
    const guard = new UserThrottlerGuard({ throttlers: [] }, {} as never, {} as never);
    const track = (req: object) => (guard as unknown as { getTracker(r: object): Promise<string> }).getTracker(req);
    expect(await track({ user: { id: "u1" }, ip: "1.2.3.4" })).toBe("user:u1");
    expect(await track({ ip: "1.2.3.4" })).toBe("1.2.3.4");
    expect(await track({ ip: "2001:db8:1:2::1" })).toBe(await track({ ip: "2001:db8:1:2:ffff:ffff:ffff:ffff" }));
    expect(await track({ ip: "2001:db8:1:2::1" })).not.toBe(await track({ ip: "2001:db8:1:3::1" }));
  });
});

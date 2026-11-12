import { createClient } from "redis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RedisThrottlerStorage } from "./throttler-redis.storage";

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

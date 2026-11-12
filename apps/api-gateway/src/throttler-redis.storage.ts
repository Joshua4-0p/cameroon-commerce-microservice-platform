import type { OnModuleDestroy } from "@nestjs/common";
import type { ThrottlerStorage } from "@nestjs/throttler";
import { createClient, type RedisClientType } from "redis";

/**
 * Fixed-window rate-limit counters in Redis, shared by every gateway replica.
 * (Own few lines instead of @nest-lab/throttler-storage-redis: that one needs ioredis, which forks
 * pnpm's @nestjs/microservices peer variant and breaks RpcException instanceof checks.)
 * ponytail: fixed window, blocked until the window ends (blockDuration ignored); sliding window if bursts at edges matter.
 */
export class RedisThrottlerStorage implements ThrottlerStorage, OnModuleDestroy {
  private readonly client: RedisClientType;
  private connecting?: Promise<unknown>;

  constructor(url: string) {
    // Fail fast instead of queueing while Redis is down.
    this.client = createClient({ url, disableOfflineQueue: true });
  }

  async increment(key: string, ttl: number, limit: number, _blockDuration: number, throttlerName: string) {
    if (!this.client.isOpen) await (this.connecting ??= this.client.connect());
    const k = `throttle:${throttlerName}:${key}`;
    const [hits, , ttlMs] = (await this.client.multi().incr(k).pExpire(k, ttl, "NX").pTTL(k).exec()) as unknown as [number, number, number];
    const seconds = Math.ceil(Math.max(ttlMs, 0) / 1000);
    const isBlocked = hits > limit;
    return { totalHits: hits, timeToExpire: seconds, isBlocked, timeToBlockExpire: isBlocked ? seconds : 0 };
  }

  async onModuleDestroy() {
    if (this.client.isOpen) await this.client.quit();
  }
}

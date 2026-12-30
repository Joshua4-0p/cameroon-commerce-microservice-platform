import { Logger, type OnModuleDestroy } from "@nestjs/common";
import { Injectable } from "@nestjs/common";
import { ThrottlerGuard, type ThrottlerStorage } from "@nestjs/throttler";
import { createClient, type RedisClientType } from "redis";

/**
 * Fixed-window rate-limit counters in Redis, shared by every gateway replica.
 * (Own few lines instead of @nest-lab/throttler-storage-redis: that one needs ioredis, which forks
 * pnpm's @nestjs/microservices peer variant and breaks RpcException instanceof checks.)
 * ponytail: fixed window, blocked until the window ends (blockDuration ignored); sliding window if bursts at edges matter.
 */
/** What the gateway needs beyond ThrottlerStorage: give back a hit and clear a counter (failed sign-ins). */
export interface CounterStorage extends ThrottlerStorage {
  decrement(key: string, throttlerName: string): Promise<void>;
  reset(key: string, throttlerName: string): Promise<void>;
}

export class RedisThrottlerStorage implements CounterStorage, OnModuleDestroy {
  private readonly client: RedisClientType;
  private readonly logger = new Logger("RedisThrottlerStorage");
  private lastError = 0;

  constructor(url: string) {
    // Fail fast instead of queueing while Redis is down: throttled routes answer 500 until it is back.
    this.client = createClient({ url, disableOfflineQueue: true });
    // node-redis emits "error" on every failed (re)connect; with no listener that would crash the gateway.
    this.client.on("error", (e: Error) => {
      if (Date.now() - this.lastError > 30_000) this.logger.error(`Redis: ${e.message}`);
      this.lastError = Date.now();
    });
    // Connect now and let node-redis reconnect on its own; awaiting connect() per request would hang while Redis is down.
    this.client.connect().catch(() => {});
  }

  async increment(key: string, ttl: number, limit: number, _blockDuration: number, throttlerName: string) {
    const k = `throttle:${throttlerName}:${key}`;
    const [hits, , ttlMs] = (await this.client.multi().incr(k).pExpire(k, ttl, "NX").pTTL(k).exec()) as unknown as [number, number, number];
    const seconds = Math.ceil(Math.max(ttlMs, 0) / 1000);
    const isBlocked = hits > limit;
    return { totalHits: hits, timeToExpire: seconds, isBlocked, timeToBlockExpire: isBlocked ? seconds : 0 };
  }

  /** Gives back one hit (a reserved attempt that did not count after all). */
  async decrement(key: string, throttlerName: string) {
    const k = `throttle:${throttlerName}:${key}`;
    // The window may have ended meanwhile: DECR would then leave a -1 with no expiry.
    if ((await this.client.decr(k)) <= 0) await this.client.del(k);
  }

  /** Forgets the window (e.g. failed sign-ins after a successful one). */
  async reset(key: string, throttlerName: string) {
    await this.client.del(`throttle:${throttlerName}:${key}`);
  }

  onModuleDestroy() {
    if (this.client.isOpen) this.client.destroy();
  }
}

/**
 * ThrottlerGuard keyed by the signed-in user (else the IP). For routes behind login: in Cameroon many customers share
 * one carrier-NAT address, so an IP limit would block strangers together.
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  protected override getTracker(req: { user?: { id: string }; ip?: string }): Promise<string> {
    return req.user ? Promise.resolve(`user:${req.user.id}`) : super.getTracker(req); // the IP, IPv6 per /64
  }
}

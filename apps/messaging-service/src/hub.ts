import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { isChatStaff } from "@repo/contracts";
import type { chat } from "@repo/proto";
import { createClient, type RedisClientType } from "redis";

/** One open Connect stream on this replica. */
export interface LiveStream {
  userId: string;
  role: string;
  push(e: chat.ServerEvent): void;
}

/** What goes through Redis: the event, whose conversation it is (routing) and who must not get it (the typer). */
export interface Fanout {
  customerId: string;
  except?: string;
  event: chat.ServerEvent;
}

const PRESENCE_TTL_S = 45;
export const PRESENCE_REFRESH_MS = 20_000;
const TYPING_TTL_S = 3;

/**
 * Cross-replica fan-out (R6): every chat event is published on one Redis channel; every replica (this one included)
 * delivers it to its own streams: a customer's streams get their conversations' events, chat staff streams all of
 * them. Typing and presence live only in Redis, with a TTL (F21).
 * ponytail: one channel for every conversation (each replica filters); a channel per conversation if traffic grows.
 */
@Injectable()
export class ChatHub implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(ChatHub.name);
  private readonly streams = new Set<LiveStream>();
  private pub!: RedisClientType;
  private sub!: RedisClientType;
  private down = false;
  /** Resolves once this replica receives fan-out: a stream is told `ready` only after that. */
  ready!: Promise<void>;
  channel = "chat:events";
  url = process.env.REDIS_URL ?? "redis://localhost:6380";

  onModuleInit() {
    this.pub = createClient({ url: this.url });
    this.sub = this.pub.duplicate();
    for (const c of [this.pub, this.sub])
      c.on("error", (e: Error) => {
        if (!this.down) this.log.error(`Redis: ${e.message}`);
        this.down = true;
      });
    // After a Redis outage the subscription is restored by node-redis, but events published meanwhile never reached
    // this replica: tell every stream `ready` again so its client re-syncs over REST.
    this.sub.on("ready", () => {
      if (!this.down) return;
      this.down = false;
      this.log.log("Redis back: streams re-sync");
      for (const s of this.streams) s.push({ ready: {} });
    });
    this.ready = (async () => {
      await Promise.all([this.pub.connect(), this.sub.connect()]);
      await this.sub.subscribe(this.channel, (raw) => this.deliver(JSON.parse(raw) as Fanout));
    })();
    this.ready.catch((e: Error) => this.log.error(`Redis subscribe failed: ${e.message}`));
  }

  async onModuleDestroy() {
    for (const c of [this.sub, this.pub]) if (c?.isOpen) c.destroy();
  }

  add(s: LiveStream) {
    this.streams.add(s);
  }

  remove(s: LiveStream) {
    this.streams.delete(s);
  }

  get size() {
    return this.streams.size;
  }

  /** Never throws: the change is committed; a lost live event is recovered by the client's re-sync. */
  publish(f: Fanout) {
    this.pub.publish(this.channel, JSON.stringify(f)).catch((e: Error) => this.log.warn(`publish failed: ${e.message}`));
  }

  deliver(f: Fanout) {
    for (const s of this.streams) if (s.userId !== f.except && (isChatStaff(s.role) || s.userId === f.customerId)) s.push(f.event);
  }

  /** The user has a live chat stream (refreshed every PRESENCE_REFRESH_MS while one is open; expires 45 s after the last). */
  touch(userId: string) {
    this.pub.set(`chat:online:${userId}`, "1", { EX: PRESENCE_TTL_S }).catch(() => undefined);
  }

  async online(userIds: string[]): Promise<Set<string>> {
    if (!userIds.length) return new Set();
    try {
      const vals = await this.pub.mGet(userIds.map((id) => `chat:online:${id}`));
      return new Set(userIds.filter((_, i) => vals[i]));
    } catch {
      return new Set(); // presence is a hint; never fail a list on it
    }
  }

  /** True at most once per TYPING_TTL_S per user and conversation: the clients show "typing" for a few seconds after each. */
  async typing(conversationId: string, userId: string): Promise<boolean> {
    return (await this.pub.set(`chat:typing:${conversationId}:${userId}`, "1", { EX: TYPING_TTL_S, NX: true })) === "OK";
  }
}

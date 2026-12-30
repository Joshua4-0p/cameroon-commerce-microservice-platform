// Logs and request correlation (R8), shared by the gateway and every service: one pino JSON logger per process, and the
// correlation id of the work in progress (an HTTP request, a gRPC call, an event) in AsyncLocalStorage. Every log line
// written while handling that work carries it: gateway -> gRPC metadata -> outbox row -> AMQP header -> consumer.
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { InterceptingCall, type Interceptor } from "@grpc/grpc-js";
import pino from "pino";

/** HTTP header, gRPC metadata key and AMQP header that carry the correlation id. */
export const CORRELATION_HEADER = "x-correlation-id";

const store = new AsyncLocalStorage<string>();

/** The correlation id of the work in progress, if any. */
export const correlationId = (): string | undefined => store.getStore();

/** An id received from outside (header, metadata): kept only if it looks like one, else a new one. */
export const acceptCorrelationId = (raw: unknown): string => (typeof raw === "string" && /^[\w.:-]{1,100}$/.test(raw) ? raw : randomUUID());

/** Runs `fn` (and everything it starts) under this correlation id; a missing or odd one is replaced by a new id. */
export const withCorrelation = <T>(id: unknown, fn: () => T): T => store.run(acceptCorrelationId(id), fn);

/** LOG_LEVEL: fatal | error | warn | info (default) | debug | trace | silent. */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  base: { service: process.env.SERVICE_NAME ?? process.env.npm_package_name },
  timestamp: pino.stdTimeFunctions.isoTime,
  mixin: () => {
    const id = store.getStore();
    return id ? { correlationId: id } : {};
  },
});

type Level = "fatal" | "error" | "warn" | "info" | "debug" | "trace";

/**
 * Nest's LoggerService on top of pino (`NestFactory.create(M, { logger: new NestLogger() })`): every `new Logger(ctx)`
 * of the app writes JSON through it. Nest calls log(message, context), error(message, stack?, context?) and
 * error(errorObject, context?).
 */
export class NestLogger {
  private write(level: Level, message: unknown, rest: unknown[]) {
    const context = rest.length && typeof rest[rest.length - 1] === "string" ? (rest.pop() as string) : undefined;
    const fields: Record<string, unknown> = context ? { context } : {};
    if (message instanceof Error) return logger[level]({ ...fields, err: message }, message.message);
    if (typeof rest[0] === "string" && rest[0].includes("\n    at ")) fields.stack = rest.shift(); // error(message, stack, context)
    if (rest.length) fields.extra = rest;
    if (typeof message === "object" && message !== null) return logger[level]({ ...fields, ...message });
    logger[level](fields, String(message));
  }
  log = (m: unknown, ...r: unknown[]) => this.write("info", m, r);
  error = (m: unknown, ...r: unknown[]) => this.write("error", m, r);
  warn = (m: unknown, ...r: unknown[]) => this.write("warn", m, r);
  debug = (m: unknown, ...r: unknown[]) => this.write("debug", m, r);
  verbose = (m: unknown, ...r: unknown[]) => this.write("trace", m, r);
  fatal = (m: unknown, ...r: unknown[]) => this.write("fatal", m, r);
}

/** Default deadline of a unary gRPC call (GRPC_DEADLINE_MS, default 15 s: a Neon cold start plus a slow transaction). */
export const GRPC_DEADLINE_MS = Number(process.env.GRPC_DEADLINE_MS) || 15_000;

/**
 * gRPC client interceptor for every outgoing call: sends the current correlation id as metadata, and gives a unary call
 * without its own deadline GRPC_DEADLINE_MS (a hung service then fails the call with DEADLINE_EXCEEDED instead of holding
 * it forever). Streams (chat Connect, notification Subscribe) get no deadline: they are meant to stay open.
 */
export const correlationInterceptor: Interceptor = (options, nextCall) => {
  const def = options.method_definition;
  const unary = !def.requestStream && !def.responseStream;
  const call = nextCall(unary && !options.deadline ? { ...options, deadline: Date.now() + GRPC_DEADLINE_MS } : options);
  const id = store.getStore();
  return new InterceptingCall(call, {
    start(metadata, listener, next) {
      if (id && !metadata.get(CORRELATION_HEADER).length) metadata.set(CORRELATION_HEADER, id);
      next(metadata, listener);
    },
  });
};

/**
 * Options for a Nest gRPC client (ClientsModule): the interceptor above, plus keepalive pings so a long-lived stream
 * through a proxy, NAT or a dead peer is noticed within ~40 s instead of hanging (the notification Subscribe stream).
 */
export const grpcClientOptions = (channelOptions: Record<string, unknown> = {}) => ({
  channelOptions: { ...channelOptions, interceptors: [correlationInterceptor] },
  keepalive: { keepaliveTimeMs: 30_000, keepaliveTimeoutMs: 10_000, keepalivePermitWithoutCalls: 1 },
});

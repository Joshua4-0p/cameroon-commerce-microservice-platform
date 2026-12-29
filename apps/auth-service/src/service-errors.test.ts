import { createServer, type Server } from "node:net";
import { status } from "@grpc/grpc-js";
import type { ArgumentsHost } from "@nestjs/common";
import { RpcException } from "@nestjs/microservices";
import { createPrismaClient } from "@repo/database";
import { isConnectionLost, isWriteConflict, ServiceExceptionFilter } from "@repo/service-kit";
import { lastValueFrom, type Observable } from "rxjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// @repo/service-kit's global filter: what a gRPC caller (the gateway) receives for an unhandled service error.
const filter = new ServiceExceptionFilter();
const sent = (e: unknown) => lastValueFrom(filter.catch(e, {} as ArgumentsHost) as Observable<unknown>).catch((err: unknown) => err);

describe("ServiceExceptionFilter", () => {
  // Real errors from Prisma on a connection the server resets (as Neon does when its compute suspends or wakes).
  let server: Server;
  let db: ReturnType<typeof createPrismaClient>;
  beforeAll(async () => {
    server = createServer((socket) => socket.resetAndDestroy());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    db = createPrismaClient(`postgresql://u:p@127.0.0.1:${(server.address() as { port: number }).port}/db?sslmode=disable`);
  });
  afterAll(async () => {
    await db.$disconnect();
    server.close();
  });

  it("a lost database connection (write P1017, transaction start, raw P2010) -> UNAVAILABLE, never retried", async () => {
    const errors = await Promise.all([
      db.user.deleteMany({ where: { id: "x" } }).catch((e: unknown) => e),
      db.$transaction(async (tx) => tx.user.count()).catch((e: unknown) => e),
      db.$queryRaw`SELECT 1`.catch((e: unknown) => e),
    ]);
    expect(errors.map((e) => (e as { code: string }).code)).toEqual(["P1017", "P1017", "P2010"]);
    for (const e of errors) expect(await sent(e)).toEqual({ code: status.UNAVAILABLE, message: "Database connection lost, try again" });
  });

  it("node-postgres and Postgres connection errors -> UNAVAILABLE", () => {
    expect(isConnectionLost(new Error("Connection terminated unexpectedly"))).toBe(true);
    expect(isConnectionLost(Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }))).toBe(true);
    expect(isConnectionLost({ code: "P2010", meta: { driverAdapterError: { cause: { originalCode: "57P01" } } } })).toBe(true);
    // Neon unreachable (seen as a 500 on /admin/notifications): P1001, a raw query's DatabaseNotReachable, ETIMEDOUT.
    expect(isConnectionLost({ code: "P1001", meta: { driverAdapterError: { cause: { kind: "DatabaseNotReachable" } } } })).toBe(true);
    expect(isConnectionLost({ code: "P2010", meta: { driverAdapterError: { cause: { kind: "DatabaseNotReachable" } } } })).toBe(true);
    expect(isConnectionLost({ code: "ETIMEDOUT" })).toBe(true);
  });

  it("a transaction timeout (P2028) -> UNAVAILABLE; a write conflict or deadlock (P2034, raw TransactionWriteConflict) -> ABORTED", async () => {
    expect(await sent({ code: "P2028", message: "Transaction already closed" })).toEqual({ code: status.UNAVAILABLE, message: "Database busy, try again" });
    const conflict = { code: status.ABORTED, message: "Changed at the same time elsewhere, try again" };
    expect(await sent({ code: "P2034", message: "deadlock" })).toEqual(conflict);
    expect(await sent({ code: "P2010", meta: { driverAdapterError: { cause: { kind: "TransactionWriteConflict" } } } })).toEqual(conflict);
    expect(isWriteConflict({ code: "P2002" })).toBe(false);
  });

  it("any other error -> INTERNAL without its details", async () => {
    expect(isConnectionLost(new Error("boom"))).toBe(false);
    expect(isConnectionLost({ code: "P2002" })).toBe(false);
    expect(await sent(new TypeError("cannot read x of undefined"))).toEqual({ code: status.INTERNAL, message: "Internal server error" });
  });

  it("RpcExceptions pass through unchanged", async () => {
    const error = { code: status.NOT_FOUND, message: "Book not found" };
    expect(await sent(new RpcException(error))).toBe(error);
  });
});

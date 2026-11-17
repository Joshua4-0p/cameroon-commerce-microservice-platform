// The address book's race handling without a database (the DB-backed behaviour is in order.integration.test.ts).
import { status } from "@grpc/grpc-js";
import { RpcException } from "@nestjs/microservices";
import { Prisma } from "@repo/database";
import type { PrismaService } from "@repo/service-kit";
import { describe, expect, it } from "vitest";
import { AddressController } from "./addresses";

// What the partial unique index "one default per user" raises when two default changes cross.
const uniqueViolation = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", { code: "P2002", clientVersion: "test" });
const racing = new AddressController({ db: { $transaction: () => Promise.reject(uniqueViolation) } } as unknown as PrismaService);

const codeOf = (p: Promise<unknown>) => p.then(() => "resolved", (e: unknown) => (e instanceof RpcException ? (e.getError() as { code: status }).code : e));

describe("address book: a concurrent default change is a 409 'try again', never a 500", () => {
  it.each([
    ["deleteAddress", () => racing.deleteAddress({ id: "a1", userId: "u1" })],
    ["setDefaultAddress", () => racing.setDefaultAddress({ id: "a1", userId: "u1" })],
  ])("%s", async (_name, call) => {
    expect(await codeOf(call())).toBe(status.FAILED_PRECONDITION);
  });
});

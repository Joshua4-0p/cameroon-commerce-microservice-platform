import { createServer, getDefaultAutoSelectFamilyAttemptTimeout, type Server } from "node:net";
import { createPrismaClient } from "@repo/database";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// @repo/database's client factory against a "database" that resets every connection, as Neon does to a
// connection when its compute suspends or restarts (the 500 on /auth/refresh after an idle period).
describe("createPrismaClient on a dropped connection", () => {
  let server: Server;
  let connections = 0;
  let db: ReturnType<typeof createPrismaClient>;

  beforeAll(async () => {
    server = createServer((socket) => {
      connections++;
      socket.resetAndDestroy();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    db = createPrismaClient(`postgresql://u:p@127.0.0.1:${port}/db?sslmode=disable`);
  });
  afterAll(async () => {
    await db.$disconnect();
    server.close();
  });

  it("retries a read once on a new connection, then reports P1017", async () => {
    connections = 0;
    await expect(db.user.findUnique({ where: { id: "x" } })).rejects.toMatchObject({ code: "P1017" });
    expect(connections).toBe(2);
  });

  it("gives each address of a host longer than a slow round trip (Node's 250 ms default abandons Neon's from Cameroon)", () => {
    expect(getDefaultAutoSelectFamilyAttemptTimeout()).toBeGreaterThanOrEqual(2_000);
  });

  it("never resends a write (it may have been applied)", async () => {
    connections = 0;
    await expect(db.user.deleteMany({ where: { id: "x" } })).rejects.toMatchObject({ code: "P1017" });
    expect(connections).toBe(1);
  });
});

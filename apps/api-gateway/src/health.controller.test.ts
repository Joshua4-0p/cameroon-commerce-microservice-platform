import { Server, ServerCredentials } from "@grpc/grpc-js";
import { HealthImplementation } from "grpc-health-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { checkGrpcHealth, readiness } from "./health.controller";

describe("readiness", () => {
  it("is ok only when every service is SERVING", async () => {
    const report = await readiness({ a: "x", b: "y" }, async () => "SERVING");
    expect(report).toEqual({ status: "ok", services: { a: "SERVING", b: "SERVING" } });
  });

  it("reports each service and is unavailable when one is not serving", async () => {
    const report = await readiness({ a: "up", b: "down" }, async (url) => (url === "up" ? "SERVING" : "DOWN"));
    expect(report).toEqual({ status: "unavailable", services: { a: "SERVING", b: "DOWN" } });
  });
});

describe("checkGrpcHealth (real gRPC health server)", () => {
  const server = new Server();
  const health = new HealthImplementation({ "": "SERVING" });
  let url: string;

  beforeAll(async () => {
    health.addToServer(server);
    const port = await new Promise<number>((ok, ko) =>
      server.bindAsync("127.0.0.1:0", ServerCredentials.createInsecure(), (e, p) => (e ? ko(e) : ok(p))),
    );
    url = `127.0.0.1:${port}`;
  });
  afterAll(() => server.forceShutdown());

  it("returns the service status", async () => {
    expect(await checkGrpcHealth(url)).toBe("SERVING");
    health.setStatus("", "NOT_SERVING");
    expect(await checkGrpcHealth(url)).toBe("NOT_SERVING");
  });

  it("returns DOWN when nothing listens", async () => {
    expect(await checkGrpcHealth("127.0.0.1:1", 500)).toBe("DOWN");
  });
});

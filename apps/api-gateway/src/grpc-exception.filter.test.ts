import { Controller, Get, Header, type INestApplication, Module, NotFoundException, Param } from "@nestjs/common";
import { APP_FILTER, NestFactory } from "@nestjs/core";
import { status } from "@grpc/grpc-js";
import { ERROR_DETAILS_KEY } from "@repo/proto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GrpcExceptionFilter } from "./grpc-exception.filter";

/** Throws what a failed ClientGrpc call rejects with: a grpc-js ServiceError. */
@Controller()
class ThrowingController {
  @Get("grpc/:code")
  grpc(@Param("code") code: string) {
    throw Object.assign(new Error(`${code} msg`), { code: Number(code), details: "boom detail", metadata: {} });
  }

  @Get("cached/:code")
  @Header("Cache-Control", "public, max-age=300")
  cached(@Param("code") code: string) {
    if (code === "ok") return { ok: true };
    throw Object.assign(new Error("x"), { code: Number(code), details: "cold start", metadata: {} });
  }

  /** A service error carrying structured details in its trailing metadata (rpcError(code, message, details)). */
  @Get("details")
  details() {
    const lines = [{ variantId: "v1", requested: 2, available: 1 }];
    const metadata = { get: (k: string) => (k === ERROR_DETAILS_KEY ? [JSON.stringify({ error: "INSUFFICIENT_STOCK", lines })] : []) };
    throw Object.assign(new Error("x"), { code: status.FAILED_PRECONDITION, details: "Not enough stock for 1 edition(s)", metadata });
  }

  @Get("http")
  @Header("Cache-Control", "public, max-age=300")
  http() {
    throw new NotFoundException("plain nest 404");
  }

  /** What the AWS SDK throws when the session expired while signing an upload URL. */
  @Get("storage")
  storage() {
    throw Object.assign(new Error("Could not load credentials from any providers"), { name: "CredentialsProviderError" });
  }

  @Get("crash")
  crash() {
    throw new Error("unexpected");
  }
}

@Module({ controllers: [ThrowingController], providers: [{ provide: APP_FILTER, useClass: GrpcExceptionFilter }] })
class TestModule {}

describe("GrpcExceptionFilter", () => {
  let app: INestApplication;
  let base: string;

  beforeAll(async () => {
    app = await NestFactory.create(TestModule, { logger: false });
    await app.listen(0);
    base = await app.getUrl();
  });
  afterAll(() => app.close());

  it.each([
    [status.INVALID_ARGUMENT, 400],
    [status.UNAUTHENTICATED, 401],
    [status.PERMISSION_DENIED, 403],
    [status.NOT_FOUND, 404],
    [status.ALREADY_EXISTS, 409],
    [status.FAILED_PRECONDITION, 409],
    [status.ABORTED, 409],
  ])("maps gRPC %i to HTTP %i with the service message", async (code, http) => {
    const res = await fetch(`${base}/grpc/${code}`);
    expect(res.status).toBe(http);
    expect(await res.json()).toEqual({ statusCode: http, message: "boom detail", error: status[code] });
  });

  it("UNAVAILABLE is a 503 with a fixed message (grpc-js's text names hosts and ports)", async () => {
    const res = await fetch(`${base}/grpc/${status.UNAVAILABLE}`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ statusCode: 503, message: "Service unavailable, try again", error: "UNAVAILABLE" });
  });

  it("DEADLINE_EXCEEDED (a call's default deadline passed) is a 504 with the same fixed message", async () => {
    const res = await fetch(`${base}/grpc/${status.DEADLINE_EXCEEDED}`);
    expect(res.status).toBe(504);
    expect(await res.json()).toEqual({ statusCode: 504, message: "Service unavailable, try again", error: "DEADLINE_EXCEEDED" });
  });

  it("merges the service's error details into the body (the insufficient-stock 409)", async () => {
    const res = await fetch(`${base}/details`);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      statusCode: 409,
      message: "Not enough stock for 1 edition(s)",
      error: "INSUFFICIENT_STOCK",
      lines: [{ variantId: "v1", requested: 2, available: 1 }],
    });
  });

  it("an AWS credential/S3 error (presigned URLs) is a 503 STORAGE_UNAVAILABLE, without its details", async () => {
    const res = await fetch(`${base}/storage`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ statusCode: 503, message: "File storage unavailable, try again later", error: "STORAGE_UNAVAILABLE" });
  });

  it("maps unlisted gRPC codes to 500 without leaking details", async () => {
    const res = await fetch(`${base}/grpc/${status.INTERNAL}`);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ statusCode: 500, message: "Internal server error", error: "INTERNAL" });
  });

  it("an error on a publicly cached route is sent with no-store (a 503 or 404 is never cached)", async () => {
    expect((await fetch(`${base}/cached/ok`)).headers.get("cache-control")).toBe("public, max-age=300");
    for (const code of [status.UNAVAILABLE, status.NOT_FOUND, status.INTERNAL]) {
      const res = await fetch(`${base}/cached/${code}`);
      expect(res.headers.get("cache-control"), String(code)).toBe("no-store");
    }
    expect((await fetch(`${base}/http`)).headers.get("cache-control")).toBe("no-store");
  });

  it("leaves Nest HttpExceptions and plain errors to Nest's default handling", async () => {
    const notFound = await fetch(`${base}/http`);
    expect(notFound.status).toBe(404);
    expect(((await notFound.json()) as { message: string }).message).toBe("plain nest 404");
    expect((await fetch(`${base}/crash`)).status).toBe(500);
  });
});

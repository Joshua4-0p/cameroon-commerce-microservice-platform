import { Controller, Get, type INestApplication, Module, NotFoundException, Param } from "@nestjs/common";
import { APP_FILTER, NestFactory } from "@nestjs/core";
import { status } from "@grpc/grpc-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GrpcExceptionFilter } from "./grpc-exception.filter";

/** Throws what a failed ClientGrpc call rejects with: a grpc-js ServiceError. */
@Controller()
class ThrowingController {
  @Get("grpc/:code")
  grpc(@Param("code") code: string) {
    throw Object.assign(new Error(`${code} msg`), { code: Number(code), details: "boom detail", metadata: {} });
  }

  @Get("http")
  http() {
    throw new NotFoundException("plain nest 404");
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
    [status.UNAVAILABLE, 503],
  ])("maps gRPC %i to HTTP %i with the service message", async (code, http) => {
    const res = await fetch(`${base}/grpc/${code}`);
    expect(res.status).toBe(http);
    expect(await res.json()).toEqual({ statusCode: http, message: "boom detail", error: status[code] });
  });

  it("maps unlisted gRPC codes to 500 without leaking details", async () => {
    const res = await fetch(`${base}/grpc/${status.INTERNAL}`);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ statusCode: 500, message: "Internal server error", error: "INTERNAL" });
  });

  it("leaves Nest HttpExceptions and plain errors to Nest's default handling", async () => {
    const notFound = await fetch(`${base}/http`);
    expect(notFound.status).toBe(404);
    expect(((await notFound.json()) as { message: string }).message).toBe("plain nest 404");
    expect((await fetch(`${base}/crash`)).status).toBe(500);
  });
});

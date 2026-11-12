import { status } from "@grpc/grpc-js";
import type { ClientGrpc } from "@nestjs/microservices";
import { REFRESH_COOKIE } from "@repo/contracts";
import { throwError } from "rxjs";
import { describe, expect, it } from "vitest";
import { AuthController } from "./auth.controller";

const failingWith = (code: status) => {
  const svc = { refresh: () => throwError(() => ({ code, details: "x" })), logout: () => throwError(() => ({ code, details: "x" })) };
  const ctl = new AuthController({ getService: () => svc } as unknown as ClientGrpc);
  ctl.onModuleInit();
  const cleared: string[] = [];
  const res = { cookie: () => {}, clearCookie: (name: string) => void cleared.push(name) };
  const req = { method: "POST", headers: { cookie: `${REFRESH_COOKIE}=abc` } };
  return { ctl, req, res, cleared };
};

describe("AuthController session cookies", () => {
  it("refresh clears cookies when the token is rejected, keeps them when auth-service is down", async () => {
    for (const code of [status.UNAUTHENTICATED, status.PERMISSION_DENIED]) {
      const { ctl, req, res, cleared } = failingWith(code);
      await expect(ctl.refresh(req, res)).rejects.toMatchObject({ code });
      expect(cleared).toHaveLength(2);
    }
    const { ctl, req, res, cleared } = failingWith(status.UNAVAILABLE);
    await expect(ctl.refresh(req, res)).rejects.toMatchObject({ code: status.UNAVAILABLE });
    expect(cleared).toHaveLength(0);
  });

  it("logout clears cookies even if auth-service is unreachable", async () => {
    const { ctl, req, res, cleared } = failingWith(status.UNAVAILABLE);
    await expect(ctl.logout(req, res)).rejects.toBeTruthy();
    expect(cleared).toHaveLength(2);
  });
});

import { Metadata } from "@grpc/grpc-js";
import { describe, expect, it } from "vitest";
import { acceptCorrelationId, CORRELATION_HEADER, correlationId, correlationInterceptor, GRPC_DEADLINE_MS, withCorrelation } from "./index";

/** Runs the interceptor on a fake call; returns the options passed down and the metadata sent. */
function intercept(def: { requestStream: boolean; responseStream: boolean }, deadline?: number) {
  let passed: { deadline?: unknown } = {};
  const metadata = new Metadata();
  const call = correlationInterceptor({ method_definition: def, deadline } as never, (o) => {
    passed = o;
    return { start: () => {}, sendMessage: () => {}, halfClose: () => {}, cancelWithStatus: () => {}, getPeer: () => "", startRead: () => {}, sendMessageWithContext: () => {} } as never;
  });
  call.start(metadata, {});
  return { passed, sent: metadata.get(CORRELATION_HEADER) };
}

describe("correlation", () => {
  it("keeps a sane incoming id, replaces a missing or odd one", () => {
    expect(acceptCorrelationId("abc-123")).toBe("abc-123");
    expect(acceptCorrelationId(undefined)).toMatch(/^[0-9a-f-]{36}$/);
    expect(acceptCorrelationId("x\ny")).not.toBe("x\ny");
    expect(acceptCorrelationId("a".repeat(101))).toHaveLength(36);
  });

  it("is visible inside withCorrelation, also after an await", async () => {
    await withCorrelation("req-1", async () => {
      await new Promise((r) => setTimeout(r, 1));
      expect(correlationId()).toBe("req-1");
    });
    expect(correlationId()).toBeUndefined();
  });

  it("gRPC: a unary call gets the id as metadata and the default deadline; a stream gets no deadline; an own deadline stays", () => {
    const unary = withCorrelation("req-2", () => intercept({ requestStream: false, responseStream: false }));
    expect(unary.sent).toEqual(["req-2"]);
    expect(Number(unary.passed.deadline) - Date.now()).toBeGreaterThan(GRPC_DEADLINE_MS - 1000);
    expect(intercept({ requestStream: true, responseStream: true }).passed.deadline).toBeUndefined();
    expect(intercept({ requestStream: false, responseStream: false }, 42).passed.deadline).toBe(42);
    expect(intercept({ requestStream: false, responseStream: false }).sent).toEqual([]); // no id outside a request
  });
});

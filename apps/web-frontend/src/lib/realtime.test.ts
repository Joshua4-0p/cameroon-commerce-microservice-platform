import { beforeEach, expect, it, vi } from "vitest";

// A fake Socket.IO client: records listeners, lets the test play the server.
class FakeSocket {
  connected = false;
  handlers = new Map<string, Set<(...a: unknown[]) => void>>();
  connect = vi.fn(() => this);
  emit = vi.fn();
  timeout = vi.fn(() => ({ emitWithAck: async (ev: string, p: unknown) => ({ ok: true, ev, p }) }));
  disconnect = vi.fn(() => this);
  on(ev: string, fn: (...a: unknown[]) => void) {
    if (!this.handlers.has(ev)) this.handlers.set(ev, new Set());
    this.handlers.get(ev)!.add(fn);
    return this;
  }
  off(ev: string, fn: (...a: unknown[]) => void) {
    this.handlers.get(ev)?.delete(fn);
    return this;
  }
  fire(ev: string, ...a: unknown[]) {
    if (ev === "connect") this.connected = true;
    if (ev === "disconnect") this.connected = false;
    this.handlers.get(ev)?.forEach((fn) => fn(...a));
  }
}
const sockets: FakeSocket[] = [];
const urls: string[] = [];
vi.mock("socket.io-client", () => ({
  io: (url: string) => {
    urls.push(url);
    const s = new FakeSocket();
    sockets.push(s);
    return s;
  },
}));
const refreshSession = vi.fn(async () => true);
vi.mock("./api", () => ({ refreshSession: () => refreshSession() }));

const { emit, listen, request } = await import("./realtime");
const flush = () => new Promise((r) => setTimeout(r));

beforeEach(() => {
  sockets.length = 0;
  urls.length = 0;
  refreshSession.mockReset().mockResolvedValue(true);
});

it("one socket per namespace, shared by listeners; events reach each; the last one to stop closes it", () => {
  const a = vi.fn();
  const b = vi.fn();
  const offA = listen("/me", { on: { "order.status_changed": a } });
  const offB = listen("/me", { on: { "order.status_changed": b } });
  expect(sockets).toHaveLength(1);
  expect(urls).toEqual([`${process.env.NEXT_PUBLIC_WS_URL ?? "http://localhost:8080"}/me`]);
  sockets[0].fire("order.status_changed", { orderId: "o1" });
  expect(a).toHaveBeenCalledWith({ orderId: "o1" });
  expect(b).toHaveBeenCalledTimes(1);
  offA();
  sockets[0].fire("order.status_changed", { orderId: "o1" });
  expect(a).toHaveBeenCalledTimes(1);
  expect(sockets[0].disconnect).not.toHaveBeenCalled();
  offB();
  expect(sockets[0].disconnect).toHaveBeenCalled();
  listen("/me", { on: {} })();
  expect(sockets).toHaveLength(2); // a new one after the last listener left
});

it("connection status drives push vs poll: true on every (re)connect, false on a drop; a late listener hears it is connected", () => {
  const seen: boolean[] = [];
  const off = listen("/admin", { on: {}, onConnected: (c) => seen.push(c) });
  sockets[0].fire("connect");
  sockets[0].fire("disconnect", "transport close"); // network: Socket.IO reconnects by itself
  sockets[0].fire("connect");
  expect(seen).toEqual([true, false, true]);
  const late: boolean[] = [];
  const off2 = listen("/admin", { on: {}, onConnected: (c) => late.push(c) });
  expect(late).toEqual([true]);
  expect(refreshSession).not.toHaveBeenCalled();
  off();
  off2();
});

it("expired access token: refresh once, then reconnect; a refresh that does not help leaves it closed (no loop)", async () => {
  const off = listen("/me", { on: {} });
  const s = sockets[0];
  s.fire("connect_error", Object.assign(new Error("UNAUTHENTICATED"), { data: { code: "UNAUTHENTICATED" } }));
  await flush();
  expect(refreshSession).toHaveBeenCalledTimes(1);
  expect(s.connect).toHaveBeenCalledTimes(1);
  s.fire("connect_error", new Error("UNAUTHENTICATED")); // still refused after the refresh
  await flush();
  expect(refreshSession).toHaveBeenCalledTimes(1);
  expect(s.connect).toHaveBeenCalledTimes(1);
  // once connected again, the server closing it at the token's expiry refreshes and reconnects
  s.fire("connect");
  s.fire("disconnect", "io server disconnect");
  await flush();
  expect(refreshSession).toHaveBeenCalledTimes(2);
  expect(s.connect).toHaveBeenCalledTimes(2);
  off();
});

it("signed out (refresh fails), or refused for another reason: no reconnect", async () => {
  refreshSession.mockResolvedValue(false);
  const off = listen("/admin", { on: {} });
  sockets[0].fire("connect_error", new Error("UNAUTHENTICATED"));
  await flush();
  expect(sockets[0].connect).not.toHaveBeenCalled();
  off();
  refreshSession.mockClear();
  const off2 = listen("/admin", { on: {} });
  sockets[1].fire("connect_error", new Error("PERMISSION_DENIED"));
  sockets[1].fire("connect_error", new Error("FORBIDDEN_ORIGIN"));
  await flush();
  expect(refreshSession).not.toHaveBeenCalled();
  expect(sockets[1].connect).not.toHaveBeenCalled();
  off2();
});

it("a failed refresh (outage) is tried again, less and less often, until it works; it stops when nobody listens", async () => {
  vi.useFakeTimers();
  try {
    refreshSession.mockResolvedValueOnce(false).mockResolvedValueOnce(false).mockResolvedValue(true);
    const off = listen("/admin", { on: {} });
    const s = sockets[0];
    s.fire("connect");
    s.fire("disconnect", "io server disconnect"); // token expiry while auth-service is down
    await vi.advanceTimersByTimeAsync(0);
    expect(refreshSession).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(refreshSession).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(9_999);
    expect(refreshSession).toHaveBeenCalledTimes(2); // backs off: 10 s next
    expect(s.connect).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(refreshSession).toHaveBeenCalledTimes(3);
    expect(s.connect).toHaveBeenCalledTimes(1);
    off();

    refreshSession.mockReset().mockResolvedValue(false);
    const off2 = listen("/admin", { on: {} });
    sockets[1].fire("connect_error", new Error("UNAUTHENTICATED"));
    await vi.advanceTimersByTimeAsync(0);
    off2();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(refreshSession).toHaveBeenCalledTimes(1); // nobody listens any more: no retry
    expect(sockets[1].connect).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it("a listener that stopped before the refresh ended does not reopen the socket", async () => {
  let done!: (v: boolean) => void;
  refreshSession.mockReturnValue(new Promise<boolean>((r) => (done = r)));
  const off = listen("/me", { on: {} });
  sockets[0].fire("connect_error", new Error("UNAUTHENTICATED"));
  off();
  done(true);
  await flush();
  expect(sockets[0].connect).not.toHaveBeenCalled();
});

it("chat: request waits for the ack on a connected socket, refuses without one (no buffered emit); emit drops while disconnected", async () => {
  const off = listen("/chat", { on: {} });
  await expect(request("/chat", "message.send", { a: 1 })).rejects.toThrow("DISCONNECTED");
  emit("/chat", "typing", { conversationId: "c" });
  expect(sockets[0].emit).not.toHaveBeenCalled();
  sockets[0].fire("connect");
  await expect(request("/chat", "message.send", { a: 1 })).resolves.toEqual({ ok: true, ev: "message.send", p: { a: 1 } });
  expect(sockets[0].timeout).toHaveBeenCalledWith(10_000);
  emit("/chat", "typing", { conversationId: "c" });
  expect(sockets[0].emit).toHaveBeenCalledWith("typing", { conversationId: "c" });
  off();
  await expect(request("/chat", "message.send", {})).rejects.toThrow("DISCONNECTED");
});

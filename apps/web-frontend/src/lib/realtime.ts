// Socket.IO from the gateway: /admin (staff notifications) and /me (the signed-in user's own order and payment updates),
// push only (Phase 7: S6, F13, F06, T7a hand-off); /chat (Phase 8, T8a hand-off) also takes client events with acks
// (`request`, `emit`). U1: import this module with `import()` from an effect, never statically, so socket.io-client is
// its own chunk, fetched only by the admin, an order page that can still change and the chat widget once opened.
import { io, type Socket } from "socket.io-client";
import { refreshSession } from "./api";

const WS_URL = process.env.NEXT_PUBLIC_WS_URL ?? "http://localhost:8080";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each event has its own payload type
type Handler = (data: any) => void;
export interface Listener {
  /** Event name -> handler (payloads: contracts NotificationView / MeOrderEvent / MePaymentEvent). */
  on: Record<string, Handler>;
  /**
   * true on every (re)connect: events sent while disconnected are not replayed, so refetch then. false when the socket
   * drops (Socket.IO reconnects by itself after a network error; the caller polls meanwhile).
   */
  onConnected?: (connected: boolean) => void;
  /** The server refused the handshake for good (e.g. TOO_MANY_CONNECTIONS on /chat): Socket.IO does not retry it. */
  onRefused?: (code: string) => void;
}

interface Entry {
  socket: Socket;
  listeners: Set<Listener>;
}
const open = new Map<string, Entry>();

/**
 * Listens on a namespace; returns the function that stops. One socket per namespace per tab, shared by every listener
 * (the bell and the centre, the order page and its payment step); the last one to stop closes it.
 */
export function listen(namespace: string, l: Listener): () => void {
  let e = open.get(namespace);
  if (!e) {
    e = connect(namespace);
    open.set(namespace, e);
  }
  const entry = e;
  entry.listeners.add(l);
  for (const [event, fn] of Object.entries(l.on)) entry.socket.on(event, fn);
  if (entry.socket.connected) l.onConnected?.(true);
  return () => {
    for (const [event, fn] of Object.entries(l.on)) entry.socket.off(event, fn);
    entry.listeners.delete(l);
    if (entry.listeners.size) return;
    entry.socket.disconnect();
    open.delete(namespace);
  };
}

/**
 * Chat (Phase 8): emits on a namespace someone listens on and waits for the ack. Rejects when the socket is not
 * connected (Socket.IO would buffer the emit and send it after a reconnect, a duplicate of the caller's own outbox
 * re-send) or after `timeoutMs`.
 */
export function request(namespace: string, event: string, payload: unknown, timeoutMs = 10_000): Promise<unknown> {
  const socket = open.get(namespace)?.socket;
  if (!socket?.connected) return Promise.reject(new Error("DISCONNECTED"));
  return socket.timeout(timeoutMs).emitWithAck(event, payload);
}

/** Fire and forget (typing): dropped while disconnected. */
export function emit(namespace: string, event: string, payload: unknown) {
  const socket = open.get(namespace)?.socket;
  if (socket?.connected) socket.emit(event, payload);
}

/**
 * The handshake sends the httpOnly access cookie. When it has expired (connect_error UNAUTHENTICATED) or the server
 * closes the socket at the token's expiry ("io server disconnect"), the session is refreshed (single-flight, shared with
 * api()) and the socket reconnects, once per failure: a refresh that succeeds but does not help leaves it closed (the
 * caller's polling goes on). A refresh that fails may be an outage (the gateway keeps the session then), so it is tried
 * again, 5 s, 10 s, ... then every 5 min, while someone listens: an admin tab open all day must not stay deaf after one
 * failed refresh. A signed-out user's next api() call sends them to sign-in. Other refusals (FORBIDDEN_ORIGIN,
 * PERMISSION_DENIED, PASSWORD_CHANGE_REQUIRED) are not retried.
 */
const RETRY_MS = 5_000;
const MAX_RETRY_MS = 5 * 60_000;
function connect(namespace: string): Entry {
  const socket = io(WS_URL + namespace, { withCredentials: true });
  const entry: Entry = { socket, listeners: new Set() };
  const status = (c: boolean) => entry.listeners.forEach((l) => l.onConnected?.(c));
  let tried = false;
  const reauth = async () => {
    if (tried) return;
    tried = true;
    for (let wait = RETRY_MS; open.get(namespace) === entry; wait = Math.min(wait * 2, MAX_RETRY_MS)) {
      if (await refreshSession()) {
        if (open.get(namespace) === entry) socket.connect();
        return;
      }
      await new Promise((r) => setTimeout(r, wait));
    }
  };
  socket.on("connect", () => {
    tried = false;
    status(true);
  });
  socket.on("disconnect", (reason) => {
    status(false);
    if (reason === "io server disconnect") void reauth();
  });
  socket.on("connect_error", (err) => {
    if (err.message === "UNAUTHENTICATED") void reauth();
    else if (err.message === "TOO_MANY_CONNECTIONS") entry.listeners.forEach((l) => l.onRefused?.(err.message));
  });
  return entry;
}

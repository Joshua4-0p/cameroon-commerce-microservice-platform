"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { lazy, Suspense, useSyncExternalStore } from "react";
import { useUser } from "@/components/session-provider";

// Customer chat dock (Phase 8, S5/F14). Mounted in the ROOT layout so the widget survives navigation between the shop,
// account and checkout layouts. This module is all the storefront ships up front (U1): a small store and the "Chat with
// us" button. The widget and socket.io-client load only once a chat was opened in this tab (sessionStorage remembers
// it across reloads).

export interface ChatTarget {
  conversationId?: string;
  productId?: string;
  orderId?: string;
  /** Book title or order number, for the header of a conversation not started yet. */
  title?: string;
}
export interface DockState {
  target: ChatTarget | null;
  open: boolean;
}

const KEY = "chat-dock";
const EMPTY: DockState = { target: null, open: false };
let state: DockState = EMPTY;
let loaded = false;
const listeners = new Set<() => void>();
/** The element that opened the widget: focus goes back to it on close. */
let opener: HTMLElement | null = null;

function read(): DockState {
  if (!loaded && typeof window !== "undefined") {
    loaded = true;
    try {
      state = { ...EMPTY, ...JSON.parse(sessionStorage.getItem(KEY) ?? "null") };
    } catch {
      state = EMPTY;
    }
  }
  return state;
}

export const dock = {
  get: read,
  set(next: Partial<DockState>) {
    state = { ...read(), ...next };
    try {
      sessionStorage.setItem(KEY, JSON.stringify(state));
    } catch {
      // private mode: the dock still works for this page view
    }
    listeners.forEach((l) => l());
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => void listeners.delete(l);
  },
  /** Opens the widget on a conversation, or on a product / order (its open conversation, else a new one). */
  open(target: ChatTarget) {
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dock.set({ target, open: true });
  },
  takeOpener() {
    const el = opener;
    opener = null;
    // gone or hidden (Next keeps a left page mounted, hidden, for back navigation): the caller falls back to the launcher
    return el?.isConnected && el.checkVisibility() ? el : null;
  },
};

const Widget = lazy(() => import("@/components/chat/chat-widget"));

/** Root layout: the widget for a signed-in customer who opened a chat in this tab (never in the admin). */
export function ChatDock() {
  const user = useUser();
  const pathname = usePathname();
  const s = useSyncExternalStore(dock.subscribe, dock.get, () => EMPTY);
  if (user?.role !== "CUSTOMER" || !s.target || pathname.startsWith("/admin")) return null;
  return (
    <Suspense fallback={null}>
      <Widget state={s} />
    </Suspense>
  );
}

/**
 * "Chat with us" (product page, order page, My messages rows). Signed out: to sign-in and back here. Staff answer in the
 * admin inbox: it links there.
 */
export function ChatButton({ className, children, ...target }: ChatTarget & { className?: string; children?: React.ReactNode }) {
  const t = useTranslations("chat");
  const user = useUser();
  const pathname = usePathname();
  if (!user || user.role !== "CUSTOMER")
    return (
      <Link href={user ? "/admin/support" : `/sign-in?next=${encodeURIComponent(pathname)}`} className={className}>
        {children ?? t("chatWithUs")}
      </Link>
    );
  return (
    <button type="button" onClick={() => dock.open(target)} className={className}>
      {children ?? t("chatWithUs")}
    </button>
  );
}

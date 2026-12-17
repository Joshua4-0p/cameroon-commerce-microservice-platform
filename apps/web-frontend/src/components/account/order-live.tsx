"use client";

import type { MeOrderEvent } from "@repo/contracts";
import { ME_NAMESPACE } from "@repo/contracts/constants";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * Keeps an order page current (Phase 7 push on /me): when this order changes status (paid, by any attempt, or expired),
 * the page is read again. Rendered only for an order that is awaiting payment or just paid; socket.io-client is loaded
 * after hydration (U1). On a reconnect the page is read again too: changes made meanwhile were not pushed.
 */
export function OrderLive({ orderId }: { orderId: string }) {
  const router = useRouter();
  useEffect(() => {
    let stop = false;
    let off: (() => void) | undefined;
    let connects = 0;
    void import("@/lib/realtime").then(({ listen }) => {
      if (stop) return;
      off = listen(ME_NAMESPACE, {
        on: { "order.status_changed": (e: MeOrderEvent) => e.orderId === orderId && router.refresh() },
        onConnected: (c) => c && connects++ > 0 && router.refresh(),
      });
    });
    return () => {
      stop = true;
      off?.();
    };
  }, [orderId, router]);
  return null;
}

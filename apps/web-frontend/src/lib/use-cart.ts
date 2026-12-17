"use client";

import { useEffect, useSyncExternalStore } from "react";
import { useSession } from "@/components/session-provider";
import { refreshSession } from "./api";
import { type CartState, cartStore, EMPTY_CART } from "./cart";

const SERVER_STATE: CartState = { cart: EMPTY_CART, status: "idle", open: false };

/**
 * The cart (lib/cart.ts store), loaded from the server on first use. With an expired session (refresh cookie, no access
 * token) the session is renewed first (single-flight, the same call SessionProvider makes), so GET /cart does not
 * answer 401 before the refresh (W11). A signed-out visitor without cookies loads the guest cart directly.
 */
export function useCart(): CartState {
  const s = useSyncExternalStore(cartStore.subscribe, cartStore.get, () => SERVER_STATE);
  const { user, canRefresh } = useSession();
  useEffect(() => {
    if (!user && canRefresh) void refreshSession().finally(() => cartStore.load());
    else void cartStore.load();
  }, [user, canRefresh]);
  return s;
}

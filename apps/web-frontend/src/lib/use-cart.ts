"use client";

import { useEffect, useSyncExternalStore } from "react";
import { type CartState, cartStore, EMPTY_CART } from "./cart";

const SERVER_STATE: CartState = { cart: EMPTY_CART, status: "idle", open: false };

/** The cart (lib/cart.ts store), loaded from the server on first use. */
export function useCart(): CartState {
  const s = useSyncExternalStore(cartStore.subscribe, cartStore.get, () => SERVER_STATE);
  useEffect(() => void cartStore.load(), []);
  return s;
}

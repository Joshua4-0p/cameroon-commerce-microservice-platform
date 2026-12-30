"use server";

import { deliveryQuote } from "@/components/shop/delivery-estimate";

/**
 * The cart drawer's delivery line, read when it opens (W2): the same place and quote as the cart page (the place
 * chosen with "Change", else the signed-in customer's default address). Only the caller's own cookies are read.
 */
export async function drawerDelivery(): Promise<{ place: string; quote: { feeXaf: number; etaMinDays: number; etaMaxDays: number } | null } | null> {
  const e = await deliveryQuote();
  if (!e) return null;
  return { place: e.place, quote: e.quote && { feeXaf: e.quote.feeXaf, etaMinDays: e.quote.etaMinDays, etaMaxDays: e.quote.etaMaxDays } };
}

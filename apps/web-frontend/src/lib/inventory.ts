// zod-free: runs in the inventory page (client)
import type { InventoryPageResponse, InventoryRow } from "@repo/contracts";
import type { StockAdjustReason } from "@repo/contracts/constants";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import { stockStatus } from "./edition";

/** Same ceiling as adjustStockSchema (the gateway refuses more). */
export const MAX_STOCK = 1_000_000;

/**
 * The adjust form. RESTOCK / RETURN: `value` = copies added; DAMAGE: copies removed; CORRECTION: `mode` "count" =
 * the new on-hand count, "delta" = a signed change ("-2", "+3").
 */
export interface AdjustForm {
  reason: StockAdjustReason;
  mode: "count" | "delta";
  value: string;
  note: string;
}

export type AdjustError = "number" | "zero" | "same" | "belowZero" | "belowReserved" | "tooMany";
export type AdjustBody = { reason: StockAdjustReason; delta?: number; newOnHand?: number; note?: string };
export type AdjustPlan =
  | { ok: true; body: AdjustBody; onHand: number; available: number }
  | { ok: false; error: AdjustError; onHand?: number; available?: number };

/**
 * What an adjustment would do, checked before it is sent: the request body (adjustStockSchema shape) and the
 * resulting on-hand / available counts. On hand never goes below the copies reserved for pending orders (the
 * service refuses it too, under a row lock).
 */
export function planAdjust(row: Pick<InventoryRow, "stockOnHand" | "stockReserved">, f: AdjustForm): AdjustPlan {
  const text = f.value.replace(/\s/g, ""); // "1 200" from a French keyboard
  const count = f.reason === "CORRECTION" && f.mode === "count";
  const signed = f.reason === "CORRECTION" && f.mode === "delta";
  if (!(signed ? /^[+-]?\d+$/ : /^\d+$/).test(text)) return { ok: false, error: "number" };
  const n = Number(text);
  if (Math.abs(n) > MAX_STOCK) return { ok: false, error: "tooMany" };
  const delta = count ? n - row.stockOnHand : f.reason === "DAMAGE" ? -n : n;
  const onHand = row.stockOnHand + delta;
  const available = onHand - row.stockReserved;
  const out = { onHand, available };
  if (onHand > MAX_STOCK) return { ok: false, error: "tooMany", ...out };
  if (delta === 0) return { ok: false, error: count ? "same" : "zero", ...out };
  if (onHand < 0) return { ok: false, error: "belowZero", ...out };
  if (onHand < row.stockReserved) return { ok: false, error: "belowReserved", ...out };
  const note = f.note.trim() || undefined;
  return { ok: true, ...out, body: count ? { reason: "CORRECTION", newOnHand: n, note } : { reason: f.reason, delta, note } };
}

/** The row with new stock numbers (the optimistic count, then the server's edition); status follows the badge rule. */
export function withStock(row: InventoryRow, s: { stockOnHand: number; stockReserved?: number; lowStockThreshold?: number }): InventoryRow {
  const stockReserved = s.stockReserved ?? row.stockReserved;
  const lowStockThreshold = s.lowStockThreshold ?? row.lowStockThreshold;
  const stockAvailable = s.stockOnHand - stockReserved;
  return { ...row, stockOnHand: s.stockOnHand, stockReserved, lowStockThreshold, stockAvailable, status: stockStatus(stockAvailable, lowStockThreshold).kind };
}

// ---- Optimistic update of the cached list pages ----

export const INVENTORY_LIST: QueryKey = ["admin-inventory", "list"];

export const patchRows = (qc: QueryClient, variantId: string, fn: (r: InventoryRow) => InventoryRow) =>
  qc.setQueriesData<InventoryPageResponse>({ queryKey: INVENTORY_LIST }, (p) => p && { ...p, items: p.items.map((r) => (r.variantId === variantId ? fn(r) : r)) });

/** Show the new count in every cached page holding the row; returns what to hand to `rollbackStock`. */
export function optimisticStock(qc: QueryClient, variantId: string, stockOnHand: number) {
  const before = qc.getQueriesData<InventoryPageResponse>({ queryKey: INVENTORY_LIST });
  patchRows(qc, variantId, (r) => withStock(r, { stockOnHand }));
  return before;
}

export const rollbackStock = (qc: QueryClient, before: [QueryKey, InventoryPageResponse | undefined][]) => {
  for (const [key, data] of before) qc.setQueryData(key, data);
};

import type { InventoryPageResponse, InventoryRow } from "@repo/contracts";
import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import { type AdjustForm, INVENTORY_LIST, optimisticStock, planAdjust, rollbackStock, withStock } from "./inventory";

const row = { stockOnHand: 10, stockReserved: 4 }; // 6 available
const form = (f: Partial<AdjustForm>): AdjustForm => ({ reason: "RESTOCK", mode: "delta", value: "", note: "", ...f });

describe("adjust dialog: body and resulting counts", () => {
  it("restock and return add copies; damage removes them", () => {
    expect(planAdjust(row, form({ value: "5" }))).toEqual({ ok: true, onHand: 15, available: 11, body: { reason: "RESTOCK", delta: 5 } });
    expect(planAdjust(row, form({ reason: "RETURN", value: "1" }))).toMatchObject({ ok: true, onHand: 11, body: { reason: "RETURN", delta: 1 } });
    expect(planAdjust(row, form({ reason: "DAMAGE", value: "2", note: "  wet box " }))).toEqual({
      ok: true,
      onHand: 8,
      available: 4,
      body: { reason: "DAMAGE", delta: -2, note: "wet box" },
    });
  });

  it("a correction sends either the counted number or a signed change", () => {
    expect(planAdjust(row, form({ reason: "CORRECTION", mode: "count", value: "7" }))).toEqual({
      ok: true,
      onHand: 7,
      available: 3,
      body: { reason: "CORRECTION", newOnHand: 7 },
    });
    expect(planAdjust(row, form({ reason: "CORRECTION", mode: "delta", value: "-3" }))).toMatchObject({ ok: true, onHand: 7, body: { delta: -3 } });
    expect(planAdjust(row, form({ reason: "CORRECTION", mode: "delta", value: "+2" }))).toMatchObject({ ok: true, onHand: 12, body: { delta: 2 } });
  });

  it("cannot go below the copies reserved for pending orders (but exactly reserved is fine)", () => {
    expect(planAdjust(row, form({ reason: "DAMAGE", value: "7" }))).toEqual({ ok: false, error: "belowReserved", onHand: 3, available: -1 });
    expect(planAdjust(row, form({ reason: "CORRECTION", mode: "count", value: "3" }))).toMatchObject({ ok: false, error: "belowReserved" });
    expect(planAdjust(row, form({ reason: "CORRECTION", mode: "delta", value: "-7" }))).toMatchObject({ ok: false, error: "belowReserved" });
    expect(planAdjust(row, form({ reason: "DAMAGE", value: "6" }))).toMatchObject({ ok: true, onHand: 4, available: 0 });
  });

  it("cannot go below 0", () => {
    expect(planAdjust({ stockOnHand: 2, stockReserved: 0 }, form({ reason: "DAMAGE", value: "3" }))).toMatchObject({ ok: false, error: "belowZero", onHand: -1 });
  });

  it("refuses what the service would refuse: no number, a sign where none belongs, 0, the same count, too many", () => {
    for (const value of ["", "abc", "2.5", "1e3", "-2", "+2"]) expect(planAdjust(row, form({ value }))).toEqual({ ok: false, error: "number" });
    expect(planAdjust(row, form({ reason: "CORRECTION", mode: "count", value: "-1" }))).toEqual({ ok: false, error: "number" });
    expect(planAdjust(row, form({ value: "0" }))).toMatchObject({ ok: false, error: "zero" });
    expect(planAdjust(row, form({ reason: "CORRECTION", mode: "delta", value: "0" }))).toMatchObject({ ok: false, error: "zero" });
    expect(planAdjust(row, form({ reason: "CORRECTION", mode: "count", value: "10" }))).toMatchObject({ ok: false, error: "same" });
    expect(planAdjust(row, form({ value: "1000001" }))).toEqual({ ok: false, error: "tooMany" });
    expect(planAdjust({ stockOnHand: 999_999, stockReserved: 0 }, form({ value: "2" }))).toMatchObject({ ok: false, error: "tooMany" });
  });

  it("reads numbers typed with spaces (French thousands)", () => {
    expect(planAdjust(row, form({ value: "1 200" }))).toMatchObject({ ok: true, onHand: 1210 });
  });
});

describe("row after an adjustment (optimistic, then the server's numbers)", () => {
  const r: InventoryRow = {
    variantId: "v",
    productId: "p",
    title: "T",
    slug: "t",
    authors: [],
    format: "PAPERBACK",
    language: "fr",
    isbn13: "9798900000008",
    stockOnHand: 3,
    stockReserved: 1,
    stockAvailable: 2,
    lowStockThreshold: 5,
    status: "low",
    isActive: true,
    productActive: true,
  };
  it("recomputes available and the badge status", () => {
    expect(withStock(r, { stockOnHand: 10 })).toMatchObject({ stockOnHand: 10, stockAvailable: 9, status: "in" });
    expect(withStock(r, { stockOnHand: 1 })).toMatchObject({ stockAvailable: 0, status: "out" });
    expect(withStock(r, { stockOnHand: 10, stockReserved: 6, lowStockThreshold: 4 })).toMatchObject({ stockAvailable: 4, status: "low" });
  });
});

describe("optimistic stock", () => {
  const r = { variantId: "v", stockOnHand: 3, stockReserved: 1, stockAvailable: 2, lowStockThreshold: 5, status: "low" } as InventoryRow;
  const page = (rows: InventoryRow[]): InventoryPageResponse => ({ items: rows, total: rows.length, page: 1, pageSize: 50 });
  it("patches every cached page holding the row, and rollback restores them exactly", () => {
    const qc = new QueryClient();
    const other = { ...r, variantId: "v2" };
    const a = page([r, other]);
    qc.setQueryData([...INVENTORY_LIST, "all", "", 1], a);
    qc.setQueryData([...INVENTORY_LIST, "low", "", 1], page([r]));
    const before = optimisticStock(qc, r.variantId, 10);
    const patched = qc.getQueryData<InventoryPageResponse>([...INVENTORY_LIST, "all", "", 1])!;
    expect(patched.items[0]).toMatchObject({ stockOnHand: 10, stockAvailable: 9, status: "in" });
    expect(patched.items[1]).toBe(other);
    expect(qc.getQueryData<InventoryPageResponse>([...INVENTORY_LIST, "low", "", 1])!.items[0].stockOnHand).toBe(10);
    rollbackStock(qc, before);
    expect(qc.getQueryData([...INVENTORY_LIST, "all", "", 1])).toEqual(a);
    expect(qc.getQueryData<InventoryPageResponse>([...INVENTORY_LIST, "low", "", 1])!.items[0]).toEqual(r);
  });
});

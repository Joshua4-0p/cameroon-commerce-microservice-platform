// zod-free entry: this module runs in the edition picker (client)
import { BOOK_FORMATS, type BookFormat, effectivePriceXaf } from "@repo/contracts/constants";

/** The edition fields the storefront needs (a subset of CatalogVariant, so it can be sent to client components). */
export interface Edition {
  /** The variant id (cart lines are editions). */
  id: string;
  isbn13: string;
  format: BookFormat;
  language: string;
  priceOverrideXaf?: number;
  stockAvailable: number;
  lowStockThreshold: number;
}

/** What one edition costs: its own price when it overrides the book's base price, else the base price. */
export const editionPrice = (basePriceXaf: number, e: Pick<Edition, "priceOverrideXaf">) =>
  effectivePriceXaf(basePriceXaf, e.priceOverrideXaf);

/** Card price: the cheapest edition, flagged `from` when the editions do not all cost the same. */
export function cardPrice(book: { priceXaf: number; variants: Pick<Edition, "priceOverrideXaf">[] }) {
  const prices = book.variants.map((v) => editionPrice(book.priceXaf, v));
  if (prices.length === 0) return { amount: book.priceXaf, from: false };
  const amount = Math.min(...prices);
  return { amount, from: prices.some((p) => p !== amount) };
}

export type StockStatus = { kind: "in" } | { kind: "low"; left: number } | { kind: "out" };

/** "In stock" / "Only N left" (at or below the low-stock threshold) / "Out of stock". */
export function stockStatus(available: number, threshold: number): StockStatus {
  if (available <= 0) return { kind: "out" };
  if (available <= threshold) return { kind: "low", left: available };
  return { kind: "in" };
}

/** Whole-book status for cards: copies across all editions against the highest threshold. */
export const bookStock = (editions: Pick<Edition, "stockAvailable" | "lowStockThreshold">[]) =>
  stockStatus(
    editions.reduce((n, e) => n + Math.max(0, e.stockAvailable), 0),
    Math.max(0, ...editions.map((e) => e.lowStockThreshold)),
  );

const inStock = (e: Edition) => e.stockAvailable > 0;
const langRank = (l: string) => (l === "fr" ? 0 : l === "en" ? 1 : 2);

export const formatsOf = (eds: Edition[]) => BOOK_FORMATS.filter((f) => eds.some((e) => e.format === f));
export const languagesOf = (eds: Edition[]) =>
  [...new Set(eds.map((e) => e.language))].sort((a, b) => langRank(a) - langRank(b) || a.localeCompare(b));

/** First selection: the edition named in the URL, else the first one in stock, else the first one. */
export function initialEdition<E extends Edition>(eds: E[], isbn?: string): E | undefined {
  return eds.find((e) => e.isbn13 === isbn) ?? eds.find(inStock) ?? eds[0];
}

type Kind = "format" | "language";

/**
 * The edition a chip selects. Keep the other attribute when that edition exists and is in stock; otherwise any
 * in-stock edition with the chip's value; otherwise the exact match; otherwise the first edition with that value.
 */
export function chipTarget<E extends Edition>(eds: E[], current: E, kind: Kind, value: string): E | undefined {
  const other: Kind = kind === "format" ? "language" : "format";
  const withValue = eds.filter((e) => e[kind] === value);
  const exact = withValue.find((e) => e[other] === current[other]);
  return (exact && inStock(exact) ? exact : undefined) ?? withValue.find(inStock) ?? exact ?? withValue[0];
}

export interface Chip<E> {
  value: string;
  selected: boolean;
  /** §11.5: a chip is disabled when the edition it would select is out of stock. */
  disabled: boolean;
  target: E;
}

/** Format chips or language chips for the current edition (format × language matrix). */
export function chips<E extends Edition>(eds: E[], current: E, kind: Kind): Chip<E>[] {
  const values: string[] = kind === "format" ? formatsOf(eds) : languagesOf(eds);
  return values.map((value) => {
    const target = chipTarget(eds, current, kind, value)!;
    const selected = current[kind] === value;
    return { value, selected, disabled: !selected && !inStock(target), target };
  });
}

/** Query string with `edition=<isbn>` set, other parameters kept (the selected edition lives in the URL). */
export function withEdition(search: string, isbn: string): string {
  const sp = new URLSearchParams(search);
  sp.set("edition", isbn);
  return `?${sp}`;
}

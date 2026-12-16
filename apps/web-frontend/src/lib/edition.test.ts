import { describe, expect, it } from "vitest";
import {
  bookStock,
  cardPrice,
  chips,
  chipTarget,
  type Edition,
  editionPrice,
  formatsOf,
  initialEdition,
  languagesOf,
  stockStatus,
  withEdition,
} from "./edition";

const ed = (isbn13: string, format: Edition["format"], language: string, stockAvailable: number, priceOverrideXaf?: number): Edition => ({
  id: isbn13,
  isbn13,
  format,
  language,
  stockAvailable,
  lowStockThreshold: 5,
  priceOverrideXaf,
});

// FR paperback (in), FR hardcover (out), EN paperback (in), EN hardcover (in), EN pocket (out)
const FR_PB = ed("9780000000001", "PAPERBACK", "fr", 12);
const FR_HC = ed("9780000000002", "HARDCOVER", "fr", 0);
const EN_PB = ed("9780000000003", "PAPERBACK", "en", 3);
const EN_HC = ed("9780000000004", "HARDCOVER", "en", 9, 15000);
const EN_PO = ed("9780000000005", "POCKET", "en", 0);
const ALL = [EN_PO, EN_HC, FR_HC, EN_PB, FR_PB];

describe("price display", () => {
  it("an edition costs its override, else the base price (an explicit 0 override counts)", () => {
    expect(editionPrice(6000, {})).toBe(6000);
    expect(editionPrice(6000, { priceOverrideXaf: 12000 })).toBe(12000);
    expect(editionPrice(6000, { priceOverrideXaf: 0 })).toBe(0);
  });

  it("the card shows the cheapest edition, 'from' only when prices differ", () => {
    expect(cardPrice({ priceXaf: 6000, variants: [{}, {}] })).toEqual({ amount: 6000, from: false });
    expect(cardPrice({ priceXaf: 6000, variants: [{}, { priceOverrideXaf: 9500 }] })).toEqual({ amount: 6000, from: true });
    expect(cardPrice({ priceXaf: 6000, variants: [{ priceOverrideXaf: 4500 }, {}] })).toEqual({ amount: 4500, from: true });
    expect(cardPrice({ priceXaf: 6000, variants: [{ priceOverrideXaf: 6000 }] })).toEqual({ amount: 6000, from: false });
    expect(cardPrice({ priceXaf: 6000, variants: [] })).toEqual({ amount: 6000, from: false });
  });
});

describe("stock badge thresholds", () => {
  it.each([
    [0, { kind: "out" }],
    [-1, { kind: "out" }],
    [1, { kind: "low", left: 1 }],
    [5, { kind: "low", left: 5 }], // at the threshold = low
    [6, { kind: "in" }],
  ])("%i available, threshold 5", (available, expected) => {
    expect(stockStatus(available, 5)).toEqual(expected);
  });

  it("threshold 0 never shows 'only N left'", () => {
    expect(stockStatus(1, 0)).toEqual({ kind: "in" });
  });

  it("a book's status adds up its editions", () => {
    expect(bookStock([FR_HC, EN_PO])).toEqual({ kind: "out" });
    expect(bookStock([FR_HC, ed("x", "POCKET", "fr", 2)])).toEqual({ kind: "low", left: 2 });
    expect(bookStock([ed("a", "POCKET", "fr", 3), ed("b", "POCKET", "en", 3)])).toEqual({ kind: "in" });
  });
});

describe("edition picker", () => {
  it("lists formats in catalogue order and languages FR, EN, then others", () => {
    expect(formatsOf(ALL)).toEqual(["PAPERBACK", "HARDCOVER", "POCKET"]);
    expect(languagesOf([...ALL, ed("x", "PAPERBACK", "de", 1)])).toEqual(["fr", "en", "de"]);
  });

  it("starts on the URL's edition, else the first in stock, else the first", () => {
    expect(initialEdition(ALL, FR_HC.isbn13)).toBe(FR_HC); // even out of stock: the link was explicit
    expect(initialEdition(ALL, "9789999999999")).toBe(EN_HC);
    expect(initialEdition(ALL)).toBe(EN_HC);
    expect(initialEdition([FR_HC, EN_PO])).toBe(FR_HC);
    expect(initialEdition([])).toBeUndefined();
  });

  it("a format chip keeps the language when that edition is in stock", () => {
    expect(chipTarget(ALL, EN_PB, "format", "HARDCOVER")).toBe(EN_HC);
    expect(chipTarget(ALL, FR_PB, "language", "en")).toBe(EN_PB);
  });

  it("falls back to another language in stock when the exact edition is out", () => {
    expect(chipTarget(ALL, FR_PB, "format", "HARDCOVER")).toBe(EN_HC); // FR hardcover is out
  });

  it("falls back to the exact (out-of-stock) edition when nothing with that value is in stock", () => {
    expect(chipTarget(ALL, EN_PB, "format", "POCKET")).toBe(EN_PO);
  });

  it("marks the selected chip and disables chips that lead to an out-of-stock edition", () => {
    const formats = chips(ALL, FR_PB, "format").map(({ value, selected, disabled, target }) => [value, selected, disabled, target.isbn13]);
    expect(formats).toEqual([
      ["PAPERBACK", true, false, FR_PB.isbn13],
      ["HARDCOVER", false, false, EN_HC.isbn13],
      ["POCKET", false, true, EN_PO.isbn13],
    ]);
    const langs = chips(ALL, EN_HC, "language").map(({ value, selected, disabled, target }) => [value, selected, disabled, target.isbn13]);
    expect(langs).toEqual([
      ["fr", false, false, FR_PB.isbn13], // FR hardcover is out -> FR paperback
      ["en", true, false, EN_HC.isbn13],
    ]);
  });

  it("the selected chip is never disabled, even when its edition is out of stock", () => {
    const c = chips(ALL, EN_PO, "format").find((x) => x.value === "POCKET")!;
    expect(c).toMatchObject({ selected: true, disabled: false });
  });

  it("puts the selected edition in the URL and keeps other parameters", () => {
    expect(withEdition("", "9780000000003")).toBe("?edition=9780000000003");
    expect(withEdition("?edition=1&utm=x", "9780000000004")).toBe("?edition=9780000000004&utm=x");
  });
});

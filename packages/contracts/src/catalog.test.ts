import { describe, expect, it } from "vitest";
import {
  createProductSchema,
  isPublicImageUrl,
  isbn13Schema,
  listProductsQuerySchema,
  updateProductSchema,
} from "./catalog";
import { effectivePriceXaf, isValidIsbn13 } from "./constants";

describe("ISBN-13", () => {
  it("accepts valid ISBNs with or without hyphens/spaces", () => {
    expect(isValidIsbn13("9782070360024")).toBe(true); // L'Étranger, Folio
    expect(isValidIsbn13("978-0-385-47454-2")).toBe(true); // Things Fall Apart
    expect(isValidIsbn13("979 10 90648 52 4")).toBe(true);
    expect(isbn13Schema.parse("978-2-07-036002-4")).toBe("9782070360024");
  });

  it("rejects a wrong checksum, wrong length, non-digits and non-978/979 prefixes", () => {
    expect(isValidIsbn13("9782070360025")).toBe(false);
    expect(isValidIsbn13("978207036002")).toBe(false);
    expect(isValidIsbn13("97820703600244")).toBe(false);
    expect(isValidIsbn13("978207036002X")).toBe(false);
    expect(isValidIsbn13("1234567890128")).toBe(false); // valid checksum, not a book prefix
    expect(isbn13Schema.safeParse("9782070360025").success).toBe(false);
  });
});

describe("edition price", () => {
  it("uses the edition override when set, otherwise the base price", () => {
    expect(effectivePriceXaf(5000, 7500)).toBe(7500);
    expect(effectivePriceXaf(5000, null)).toBe(5000);
    expect(effectivePriceXaf(5000, undefined)).toBe(5000);
    expect(effectivePriceXaf(5000, 0)).toBe(0); // an explicit 0 override is kept, not treated as "unset"
  });
});

describe("image URL prefix", () => {
  const base = "https://bucket.s3.us-east-1.amazonaws.com";
  it("accepts uploads under the folder", () => {
    expect(isPublicImageUrl(`${base}/public/products/2026/a.webp`, base, "public/products")).toBe(true);
    expect(isPublicImageUrl(`${base}/public/categories/2026/a.png`, `${base}/`, "public/categories")).toBe(true);
  });
  it("rejects other hosts, folders, traversal, queries and lookalike hosts", () => {
    for (const url of [
      "https://evil.example/public/products/a.webp",
      `${base}/public/categories/a.webp`,
      `${base}/private/imports/a.csv`,
      `${base}/public/products/../../private/imports/a.csv`,
      `${base}/public/products/a.webp?x=1`,
      `${base}/public/products/`,
      `${base}.evil.example/public/products/a.webp`,
      "not a url",
    ])
      expect(isPublicImageUrl(url, base, "public/products"), url).toBe(false);
  });
});

describe("product schemas", () => {
  const variant = { format: "PAPERBACK", language: "FR", isbn13: "978-2-07-036002-4" };
  it("normalises a create payload and applies defaults", () => {
    const p = createProductSchema.parse({ categoryId: "c", title: " L'Étranger ", authors: ["Albert Camus"], priceXaf: 4500, variants: [variant] });
    expect(p).toMatchObject({ title: "L'Étranger", isActive: true, imageUrls: [], description: "" });
    expect(p.variants[0]).toMatchObject({ language: "fr", isbn13: "9782070360024", lowStockThreshold: 5, isActive: true });
  });
  it("lists an author once even when sent twice", () => {
    const p = createProductSchema.parse({ categoryId: "c", title: "T", authors: ["Stephen King", "Stephen King"], priceXaf: 1000, variants: [variant] });
    expect(p.authors).toEqual(["Stephen King"]);
  });
  it("rejects duplicate ISBNs, no edition, decimals in prices and bad formats", () => {
    const base = { categoryId: "c", title: "T", authors: ["A"], priceXaf: 1000 };
    expect(createProductSchema.safeParse({ ...base, variants: [variant, variant] }).success).toBe(false);
    expect(createProductSchema.safeParse({ ...base, variants: [] }).success).toBe(false);
    expect(createProductSchema.safeParse({ ...base, priceXaf: 1000.5, variants: [variant] }).success).toBe(false);
    expect(createProductSchema.safeParse({ ...base, variants: [{ ...variant, format: "EBOOK" }] }).success).toBe(false);
  });
  it("update: empty is refused, '' clears an optional text", () => {
    expect(updateProductSchema.safeParse({}).success).toBe(false);
    expect(updateProductSchema.parse({ subtitle: "" })).toEqual({ subtitle: null });
  });
  it("an edition with id is a partial patch (no defaults); without id it is a full new edition", () => {
    const { variants } = updateProductSchema.parse({
      variants: [{ id: "v1", priceXaf: null }, { id: "v2" }, { format: "POCKET", language: "FR", isbn13: "978-2-07-036002-4" }],
    });
    expect(variants).toEqual([
      { id: "v1", priceXaf: null },
      { id: "v2" },
      { format: "POCKET", language: "fr", isbn13: "9782070360024", lowStockThreshold: 5, isActive: true },
    ]);
    expect(updateProductSchema.safeParse({ variants: [{ format: "POCKET" }] }).success).toBe(false); // new edition needs ISBN etc.
    expect(updateProductSchema.safeParse({ variants: [{ id: "v1", isbn13: "123" }] }).success).toBe(false);
  });

  it("list query coerces query-string values", () => {
    expect(listProductsQuerySchema.parse({ inStock: "true", minPrice: "1000", page: "2" })).toMatchObject({ inStock: true, minPrice: 1000, page: 2, pageSize: 24 });
    expect(listProductsQuerySchema.safeParse({ pageSize: "500" }).success).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { IMPORT_COLUMNS, importIssueMessage, importReportKey } from "./constants";
import { adjustStockSchema, importIssues, importRowSchema, startImportSchema } from "./inventory";

const BASE = "https://bucket.s3.us-east-1.amazonaws.com";
const schema = importRowSchema(BASE);

const row = (over: Record<string, unknown> = {}) => ({
  book_handle: "l-etranger",
  title: "L'Étranger",
  subtitle: "",
  authors: "Albert Camus",
  publisher: "Gallimard",
  published_year: "1942",
  page_count: "184",
  description: "",
  isbn13: "978-2-07-036002-4",
  format: "paperback",
  language: "FR",
  price_xaf: "4 500",
  stock_quantity: "12",
  low_stock_threshold: "",
  image_urls: "",
  ...over,
});
const errorsOf = (r: Record<string, unknown>) => {
  const res = schema.safeParse(r);
  return res.success ? {} : Object.fromEntries(res.error.issues.map((i) => [i.path.join("."), i.message]));
};

describe("import row schema", () => {
  it("has exactly the template columns", () => {
    expect(Object.keys(schema.shape)).toEqual([...IMPORT_COLUMNS]);
  });

  it("normalises a valid row: ISBN digits, format upper case, language lower case, spaces in numbers, defaults", () => {
    expect(schema.parse(row())).toEqual({
      book_handle: "l-etranger",
      title: "L'Étranger",
      subtitle: undefined,
      authors: ["Albert Camus"],
      publisher: "Gallimard",
      published_year: 1942,
      page_count: 184,
      description: "",
      isbn13: "9782070360024",
      format: "PAPERBACK",
      language: "fr",
      price_xaf: 4500,
      stock_quantity: 12,
      low_stock_threshold: 5,
      image_urls: [],
    });
  });

  it("splits authors and image URLs on ';' and drops blanks", () => {
    const img = `${BASE}/public/products/2026/a.webp`;
    const r = schema.parse(row({ authors: " Chinua Achebe ; ;Wole Soyinka", image_urls: `${img}; ${img.replace("a.", "b.")}` }));
    expect(r.authors).toEqual(["Chinua Achebe", "Wole Soyinka"]);
    expect(schema.parse(row({ authors: "Patti Smith; Patti Smith" })).authors).toEqual(["Patti Smith"]);
    expect(r.image_urls).toEqual([img, img.replace("a.", "b.")]);
  });

  it("accepts JSON values: numbers and arrays", () => {
    const r = schema.parse(row({ isbn13: 9782070360024, price_xaf: 4500, stock_quantity: 0, authors: ["A", "B"], page_count: undefined }));
    expect(r).toMatchObject({ isbn13: "9782070360024", price_xaf: 4500, stock_quantity: 0, authors: ["A", "B"], page_count: undefined });
  });

  it("rejects a wrong ISBN-13 checksum", () => {
    expect(errorsOf(row({ isbn13: "9782070360025" }))).toHaveProperty("isbn13");
  });

  it("requires handle, title, authors, isbn13, format, language, price and stock", () => {
    const e = errorsOf({});
    for (const col of ["book_handle", "title", "authors", "isbn13", "format", "language", "price_xaf", "stock_quantity"])
      expect(e, col).toHaveProperty(col);
    for (const col of ["subtitle", "publisher", "published_year", "page_count", "description", "low_stock_threshold", "image_urls"])
      expect(e, col).not.toHaveProperty(col);
    expect(errorsOf(row({ title: "   " }))).toEqual({ title: "required" });
    expect(errorsOf(row({ authors: " ; " }))).toEqual({ authors: "required" });
  });

  it("numbers must be whole and in range", () => {
    for (const [col, value] of [
      ["price_xaf", "4500.5"],
      ["price_xaf", "-1"],
      ["price_xaf", "abc"],
      ["price_xaf", "1e3"],
      ["stock_quantity", "-3"],
      ["stock_quantity", "2,5"],
      ["published_year", "1200"],
      ["page_count", "0"],
      ["low_stock_threshold", "-1"],
    ])
      expect(errorsOf(row({ [col]: value })), `${col}=${value}`).toHaveProperty(col);
    expect(errorsOf(row({ price_xaf: "abc" }))).toEqual({ price_xaf: "not_whole_number" });
    expect(errorsOf(row({ stock_quantity: "-3" }))).toEqual({ stock_quantity: "too_small" });
    expect(errorsOf(row({ title: "x".repeat(301) }))).toEqual({ title: "too_long" });
  });

  it("format and language must be known values", () => {
    expect(errorsOf(row({ format: "EBOOK" }))).toHaveProperty("format");
    expect(errorsOf(row({ language: "fra" }))).toHaveProperty("language");
    expect(schema.parse(row({ format: "Hardcover", language: "en" }))).toMatchObject({ format: "HARDCOVER", language: "en" });
  });

  it("image URLs must be uploads under public/products/", () => {
    for (const url of [
      "https://evil.example/public/products/a.webp",
      `${BASE}/public/categories/a.webp`,
      `${BASE}/private/imports/2026/a.csv`,
      `${BASE}/public/products/../../private/x.csv`,
      "not a url",
    ])
      expect(errorsOf(row({ image_urls: url })), url).toHaveProperty("image_urls");
  });
});

describe("import errors: stable codes, FR/EN messages (F01)", () => {
  const issues = (r: Record<string, unknown>) => {
    const res = schema.safeParse(r);
    return res.success ? [] : importIssues(res.error.issues);
  };
  it("every rejected cell gets a known code, its column and its limit", () => {
    expect(issues({})).toEqual(
      ["book_handle", "title", "authors", "isbn13", "format", "language", "price_xaf", "stock_quantity"].map((column) => ({ column, code: "required" })),
    );
    expect(issues(row({ isbn13: "9782070360025", format: "EBOOK", language: "fra", image_urls: "https://evil.example/x.webp" }))).toEqual([
      { column: "isbn13", code: "invalid" },
      { column: "format", code: "invalid" },
      { column: "language", code: "invalid" },
      { column: "image_urls", code: "invalid" },
    ]);
    expect(issues(row({ price_xaf: "4500.5", stock_quantity: "-3", title: "x".repeat(301), authors: Array(21).fill("A").join(";") }))).toEqual([
      { column: "title", code: "too_long", n: 300 },
      { column: "authors", code: "too_many", n: 20 },
      { column: "price_xaf", code: "not_whole_number" },
      { column: "stock_quantity", code: "too_small", n: 0 },
    ]);
    expect(issues(row({ authors: ["A", 7] }))).toEqual([{ column: "authors", code: "invalid" }]);
  });
  it("renders short, actionable messages in French (default) and English", () => {
    expect(importIssueMessage({ column: "price_xaf", code: "not_whole_number" }, "fr")).toBe("price_xaf : nombre entier attendu, ex. 4500");
    expect(importIssueMessage({ column: "price_xaf", code: "not_whole_number" }, "en")).toBe("price_xaf: enter a whole number, e.g. 4500");
    expect(importIssueMessage({ column: "isbn13", code: "duplicate_isbn", n: 12 }, "fr")).toBe("isbn13 : même ISBN-13 que la ligne 12");
    expect(importIssueMessage({ column: "stock_quantity", code: "below_reserved", n: 2 }, "en")).toBe(
      "stock_quantity: cannot be below the 2 copies reserved for pending orders",
    );
    expect(importIssueMessage({ column: "isbn13", code: "invalid" }, "en")).toContain("not a valid ISBN-13");
    expect(importIssueMessage({ column: "subtitle", code: "invalid" }, "fr")).toBe("subtitle : valeur invalide");
    expect(importReportKey("private/import-reports/2026/j.csv", "en")).toBe("private/import-reports/2026/j.en.csv");
    expect(importReportKey("private/import-reports/2026/j.csv", "fr")).toBe("private/import-reports/2026/j.csv");
  });
});

describe("start import: fileKey must be a presigned upload under private/imports/", () => {
  const key = "private/imports/2026/0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b.csv";
  it("accepts the key shape the sign endpoint issues (csv or json)", () => {
    expect(startImportSchema.safeParse({ categoryId: "c1", fileKey: key, dryRun: true }).success).toBe(true);
    expect(startImportSchema.safeParse({ categoryId: "c1", fileKey: key.replace(".csv", ".json"), dryRun: false }).success).toBe(true);
  });
  it("rejects other folders, traversal, absolute paths, URLs and other extensions", () => {
    for (const fileKey of [
      "private/import-reports/2026/0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b.csv",
      "public/products/2026/0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b.csv",
      "private/imports/../import-reports/0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b.csv",
      "private/imports/2026/../../auth/0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b.csv",
      "private/imports/2026/%2e%2e/0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b.csv",
      `/${key}`,
      `https://bucket.s3.amazonaws.com/${key}`,
      key.replace(".csv", ".exe"),
      `${key}\n`,
      "private/imports/2026/whatever.csv",
    ])
      expect(startImportSchema.safeParse({ categoryId: "c1", fileKey, dryRun: true }).success, fileKey).toBe(false);
  });
});

describe("adjust stock body", () => {
  const ok = (b: object) => adjustStockSchema.safeParse(b).success;
  it("RESTOCK/RETURN add, DAMAGE removes, CORRECTION is signed or a count", () => {
    expect(ok({ reason: "RESTOCK", delta: 5 })).toBe(true);
    expect(ok({ reason: "RESTOCK", delta: -5 })).toBe(false);
    expect(ok({ reason: "RETURN", delta: 1 })).toBe(true);
    expect(ok({ reason: "DAMAGE", delta: -2, note: "water" })).toBe(true);
    expect(ok({ reason: "DAMAGE", delta: 2 })).toBe(false);
    expect(ok({ reason: "CORRECTION", delta: -3 })).toBe(true);
    expect(ok({ reason: "CORRECTION", newOnHand: 0 })).toBe(true);
  });
  it("exactly one of delta / newOnHand; a count only as CORRECTION; no zero delta; no unknown reason", () => {
    expect(ok({ reason: "CORRECTION" })).toBe(false);
    expect(ok({ reason: "CORRECTION", delta: 1, newOnHand: 4 })).toBe(false);
    expect(ok({ reason: "RESTOCK", newOnHand: 10 })).toBe(false);
    expect(ok({ reason: "CORRECTION", delta: 0 })).toBe(false);
    expect(ok({ reason: "CORRECTION", newOnHand: -1 })).toBe(false);
    expect(ok({ reason: "SALE", delta: -1 })).toBe(false);
    expect(ok({ reason: "RESTOCK", delta: 1.5 })).toBe(false);
  });
});

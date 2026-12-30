import { type CatalogProduct, createProductSchema } from "@repo/contracts";
import { describe, expect, it } from "vitest";
import { type BookValues, isbnState, newEdition, toPatch, toValues, validate } from "./book-form";

const book: CatalogProduct = {
  id: "b1",
  categoryId: "c1",
  title: "L'Étranger",
  subtitle: "Roman",
  authors: ["Albert Camus"],
  publisher: "Gallimard",
  publishedYear: 1942,
  slug: "l-etranger",
  description: "",
  priceXaf: 4500,
  imageUrls: ["https://b.example/public/products/a.webp", "https://b.example/public/products/b.webp"],
  isActive: true,
  createdAt: "",
  updatedAt: "",
  variants: [
    {
      id: "v1",
      productId: "b1",
      format: "PAPERBACK",
      language: "fr",
      isbn13: "9782070360024",
      priceXaf: 4500,
      stockOnHand: 4,
      stockReserved: 1,
      stockAvailable: 3,
      lowStockThreshold: 5,
      isActive: true,
    },
    {
      id: "v2",
      productId: "b1",
      format: "HARDCOVER",
      language: "en",
      isbn13: "9780141182506",
      priceOverrideXaf: 9500,
      priceXaf: 9500,
      stockOnHand: 7,
      stockReserved: 0,
      stockAvailable: 7,
      lowStockThreshold: 2,
      isActive: true,
    },
  ],
};

const edit = (fn: (v: BookValues) => void) => {
  const v = structuredClone(toValues(book));
  fn(v);
  return v;
};
const saved = toValues(book);

describe("form values", () => {
  it("an edition without its own price shows an empty price field (= base price); stock is never a form value", () => {
    expect(saved.variants.map((e) => [e.id, e.priceXaf, e.stockOnHand])).toEqual([
      ["v1", "", ""],
      ["v2", "9500", ""],
    ]);
    expect(saved).toMatchObject({ priceXaf: "4500", publishedYear: "1942", pageCount: "", subtitle: "Roman" });
  });

  it("a new book starts with one French paperback edition and is invalid until filled", () => {
    const v = toValues();
    expect(v.variants).toEqual([newEdition()]);
    expect(Object.keys(validate(v, createProductSchema).errors)).toEqual(expect.arrayContaining(["categoryId", "title", "authors", "priceXaf", "variants.0.isbn13"]));
  });

  it("validation keys errors by form path, including duplicate ISBNs and required numbers", () => {
    const v = edit((v) => {
      v.variants[1].isbn13 = "978-2-07-036002-4"; // same as v1
      v.variants[0].lowStockThreshold = "";
      v.priceXaf = "12.5";
    });
    expect(validate(v, createProductSchema).errors).toEqual({ "variants.1.isbn13": "isbnDuplicate", "variants.0.lowStockThreshold": "lowStockThreshold", priceXaf: "priceXaf" });
    expect(validate(edit((v) => (v.variants[1].isbn13 = "9782070360024")), createProductSchema).errors).toEqual({ "variants.1.isbn13": "isbnDuplicate" });
    expect(validate(edit((v) => (v.variants = [])), createProductSchema).errors).toEqual({ variants: "variantsMin" });
    expect(validate(saved, createProductSchema).errors).toEqual({});
  });
});

describe("PATCH diff (only what changed)", () => {
  it("nothing changed -> null", () => {
    expect(toPatch(saved, structuredClone(saved))).toBeNull();
  });

  it("base price only", () => {
    expect(toPatch(saved, edit((v) => (v.priceXaf = "5 000")))).toEqual({ priceXaf: 5000 });
  });

  it("an edition price change sends that edition's id and price only", () => {
    expect(toPatch(saved, edit((v) => (v.variants[0].priceXaf = "6000")))).toEqual({ variants: [{ id: "v1", priceXaf: 6000 }] });
  });

  it("clearing an edition price sends null (back to the base price)", () => {
    expect(toPatch(saved, edit((v) => (v.variants[1].priceXaf = "")))).toEqual({ variants: [{ id: "v2", priceXaf: null }] });
  });

  it("several fields on one edition, nothing for untouched editions", () => {
    const p = toPatch(
      saved,
      edit((v) => {
        v.variants[1].lowStockThreshold = "3";
        v.variants[1].isActive = false;
      }),
    );
    expect(p).toEqual({ variants: [{ id: "v2", lowStockThreshold: 3, isActive: false }] });
  });

  it("the same ISBN retyped with hyphens is not a change; a different one is", () => {
    expect(toPatch(saved, edit((v) => (v.variants[0].isbn13 = "978-2-07-036002-4")))).toBeNull();
    expect(toPatch(saved, edit((v) => (v.variants[0].isbn13 = "978-2-07-041311-9")))).toEqual({ variants: [{ id: "v1", isbn13: "9782070413119" }] });
  });

  it("a new edition is sent in full without id, with its opening stock; no price key when it uses the base price", () => {
    const p = toPatch(
      saved,
      edit((v) => v.variants.push({ ...newEdition("POCKET", "fr"), isbn13: "978-2-07-041311-9", stockOnHand: "2" })),
    );
    expect(p).toEqual({
      variants: [{ format: "POCKET", language: "fr", isbn13: "9782070413119", stockOnHand: 2, lowStockThreshold: 5, isActive: true }],
    });
  });

  it("clearing optional book fields sends null; list fields are sent whole when reordered", () => {
    const p = toPatch(
      saved,
      edit((v) => {
        v.subtitle = "  ";
        v.publishedYear = "";
        v.imageUrls = [v.imageUrls[1], v.imageUrls[0]];
        v.authors = ["Albert Camus", "Jean Dupont"];
      }),
    );
    expect(p).toEqual({ subtitle: null, publishedYear: null, imageUrls: [book.imageUrls[1], book.imageUrls[0]], authors: ["Albert Camus", "Jean Dupont"] });
  });

  it("deactivating the book", () => {
    expect(toPatch(saved, edit((v) => (v.isActive = false)))).toEqual({ isActive: false });
  });
});

describe("ISBN-13 field (live)", () => {
  it.each([
    ["", "empty"],
    ["978207", "incomplete"],
    ["978-2-07", "incomplete"],
    ["97", "incomplete"],
    ["9782070360024", "valid"],
    ["978-2-07-036002-4", "valid"],
    ["978 0 14 118250 6", "valid"],
    ["9782070360025", "invalid"], // wrong check digit
    ["123", "invalid"], // not 978/979
    ["97820703600241", "invalid"], // 14 digits
    ["978207036002X", "invalid"],
  ])("%s -> %s", (raw, state) => {
    expect(isbnState(raw)).toBe(state);
  });
});

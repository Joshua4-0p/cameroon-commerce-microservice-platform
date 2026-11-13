import { isValidIsbn13 } from "@repo/contracts";
import { describe, expect, it } from "vitest";
import { slugify } from "./common";
import {
  cleanDescription,
  editionFormat,
  editionLanguage,
  generatePrice,
  generateStock,
  isbn10to13,
  isUsableCover,
  jpegSize,
  pickCategory,
  pickEditions,
  TOP_LEVEL_SLUGS,
} from "./demo-seed-lib";
import { CATEGORY_TREE } from "./seed-categories";

const seq = (...xs: number[]) => {
  let i = 0;
  return () => xs[i++ % xs.length]!;
};

/** Minimal JPEG: SOI, an APP0 segment, then SOF0 with the given size. */
function jpeg(width: number, height: number, padTo = 0) {
  const head = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x03];
  return Uint8Array.from([...head, ...new Array(Math.max(0, padTo - head.length)).fill(0)]);
}

describe("ISBN", () => {
  it("converts ISBN-10 to the official ISBN-13", () => {
    expect(isbn10to13("2-7087-0568-7")).toBe("9782708705685");
    expect(isbn10to13("043590088X")).toBeNull(); // bad check digit
    expect(isbn10to13("080442957X")).toBe("9780804429573"); // X check digit
    expect(isValidIsbn13(isbn10to13("0435900889")!)).toBe(true);
  });
});

describe("pickEditions", () => {
  const fr = { isbn_10: ["2708705687"], languages: [{ key: "/languages/fre" }], publishers: ["Présence Africaine"] };
  const en = { isbn_13: ["9780435900885"], languages: [{ key: "/languages/eng" }], covers: [275044], physical_format: "Paperback" };
  it("keeps one FR and one EN edition with real ISBNs, cover first", () => {
    const out = pickEditions([{ isbn_13: ["9780435900880"], languages: [{ key: "/languages/eng" }] }, en, fr]);
    expect(out.map((e) => [e.language, e.isbn13])).toEqual([
      ["fr", "9782708705685"],
      ["en", "9780435900885"],
    ]);
    expect(out[1]!.coverId).toBe(275044);
  });
  it("drops bad checksums, unknown/ambiguous languages, other languages and duplicate format x language", () => {
    expect(
      pickEditions([
        { isbn_13: ["9780435900880"], languages: [{ key: "/languages/eng" }] },
        { isbn_13: ["9781577664185"], languages: [{ key: "/languages/eng" }, { key: "/languages/fre" }] },
        { isbn_13: ["9781577664185"] },
        { isbn_13: ["9781577664185"], languages: [{ key: "/languages/ger" }] },
      ]),
    ).toEqual([]);
    expect(pickEditions([en, { ...en, isbn_13: ["9781577664185"] }])).toHaveLength(1);
  });
  it("skips ISBNs taken by another book and caps at 3", () => {
    expect(pickEditions([en], new Set(["9780435900885"]))).toEqual([]);
    const many = [
      { ...en, physical_format: "Hardcover" },
      { ...en, isbn_13: ["9781577664185"] },
      { ...fr, physical_format: "Poche" },
      { ...fr, isbn_10: ["2708703269"] },
    ];
    expect(pickEditions(many)).toHaveLength(3);
  });
  it("maps formats and languages", () => {
    expect(editionFormat("Hardcover", undefined)).toBe("HARDCOVER");
    expect(editionFormat("Mass Market Paperback", undefined)).toBe("POCKET");
    expect(editionFormat(undefined, "Folio")).toBe("POCKET");
    expect(editionFormat(undefined, "Gallimard")).toBe("PAPERBACK");
    expect(editionLanguage([{ key: "/languages/und" }, { key: "/languages/fre" }])).toBe("fr");
    expect(editionLanguage(undefined)).toBeNull();
  });
});

describe("covers", () => {
  it("reads JPEG dimensions", () => {
    expect(jpegSize(jpeg(300, 450))).toEqual({ width: 300, height: 450 });
    expect(jpegSize(Uint8Array.from([0x47, 0x49, 0x46]))).toBeNull(); // GIF
  });
  it("rejects placeholders, thumbnails and landscape images", () => {
    expect(isUsableCover(jpeg(300, 450, 20_000))).toBe(true);
    expect(isUsableCover(jpeg(1, 1, 20_000))).toBe(false);
    expect(isUsableCover(jpeg(300, 450, 800))).toBe(false); // too few bytes
    expect(isUsableCover(jpeg(600, 300, 20_000))).toBe(false);
  });
});

describe("pickCategory", () => {
  it("chooses the sub-category from the subjects", () => {
    expect(pickCategory("romans-fiction", ["Fiction, thrillers, general"])).toBe("thriller-suspense");
    expect(pickCategory("romans-fiction", ["Detective and mystery stories"])).toBe("policier-polar");
    expect(pickCategory("bd-manga-comics", ["Comic books, strips, etc.", "Manga"])).toBe("manga");
    expect(pickCategory("cuisine-bien-etre", ["Cooking, African"])).toBe("cuisine-africaine");
  });
  it("the query's sub-category wins over noisy subjects; top level when nothing matches", () => {
    expect(pickCategory("romans-fiction", ["Fiction", "Fantasy fiction", "Love stories"], { fallback: "classiques" })).toBe("classiques");
    expect(pickCategory("litterature-africaine", ["Fiction"], { authors: ["Mongo Beti"], fallback: "theatre" })).toBe("auteurs-camerounais");
    expect(pickCategory("litterature-africaine", ["Fiction"], { authors: ["Alain Patrice Nganang"] })).toBe("auteurs-camerounais");
    expect(pickCategory("litterature-africaine", ["Fiction"], { authors: ["Chinua Achebe"], languages: ["fr", "en"], fallback: "romans-africains-anglophones" })).toBe(
      "romans-africains-anglophones",
    );
    expect(pickCategory("romans-fiction", ["Fiction"])).toBe("romans-fiction");
  });
  it("African literature: Cameroonian author, then genre, then language", () => {
    expect(pickCategory("litterature-africaine", ["Poetry"], { authors: ["Leonora Miano"] })).toBe("auteurs-camerounais");
    expect(pickCategory("litterature-africaine", ["Poetry"], { authors: ["Léopold Sédar Senghor"] })).toBe("poesie");
    expect(pickCategory("litterature-africaine", ["Fiction"], { authors: ["Mariama Bâ"], languages: ["fr"] })).toBe("romans-africains-francophones");
    expect(pickCategory("litterature-africaine", ["Fiction"], { authors: ["Chinua Achebe"], languages: ["en"] })).toBe("romans-africains-anglophones");
  });
  it("every slug used by the rules exists in the §11.8 tree", () => {
    const tops = CATEGORY_TREE.map(([fr]) => slugify(fr));
    expect(TOP_LEVEL_SLUGS.sort()).toEqual([...tops].sort());
    const all = new Set(CATEGORY_TREE.flatMap(([fr, , kids = []]) => [slugify(fr), ...kids.map(([k, , s]) => s ?? slugify(k))]));
    const subjectsBySub: [string, string, string][] = [
      ["romans-fiction", "horror", "horreur"],
      ["jeunesse", "picture books", "albums-0-5-ans"],
      ["scolaire", "study guides", "preparation-aux-examens"],
      ["universite-pro", "medicine", "medecine-sante"],
      ["religion-spiritualite", "bible", "christianisme-bibles-devotions"],
      ["histoire-societe", "africa", "histoire-de-l-afrique"],
      ["developpement-personnel", "self-help", "epanouissement-personnel"],
    ];
    for (const [top, subject, sub] of subjectsBySub) {
      expect(pickCategory(top, [subject])).toBe(sub);
      expect(all.has(sub)).toBe(true);
    }
  });
});

describe("prices and stock", () => {
  it("stays in range and rounds to 100 (500 from 10 000)", () => {
    const rand = Math.random;
    for (let i = 0; i < 2000; i++) {
      const p = generatePrice("romans-fiction", "POCKET", rand);
      expect(p).toBeGreaterThanOrEqual(2_500);
      expect(p).toBeLessThanOrEqual(5_000);
      expect(p % 100).toBe(0);
      const u = generatePrice("universite-pro", "PAPERBACK", rand);
      expect(u).toBeGreaterThanOrEqual(10_000);
      expect(u).toBeLessThanOrEqual(35_000);
      expect(u % 500).toBe(0);
      const s = generatePrice("scolaire", "HARDCOVER", rand);
      expect(s).toBeGreaterThanOrEqual(2_000);
      expect(s).toBeLessThanOrEqual(8_000);
      expect(Number.isInteger(s)).toBe(true);
    }
    expect(generatePrice("romans-fiction", "HARDCOVER", () => 0)).toBe(9_000);
    expect(generatePrice("romans-fiction", "HARDCOVER", () => 0.9999)).toBe(25_000);
  });
  it("stock: out, low and normal bands", () => {
    expect(generateStock(seq(0.01))).toBe(0);
    expect(generateStock(seq(0.1, 0.99))).toBe(5);
    expect(generateStock(seq(0.1, 0))).toBe(1);
    expect(generateStock(seq(0.5, 0))).toBe(6);
  });
});

describe("cleanDescription", () => {
  it("keeps the text and strips link lists", () => {
    expect(cleanDescription({ type: "/type/text", value: "A [novel][1] about [Kala](https://x).\n----------\nSee also" })).toBe("A novel about Kala.");
    expect(cleanDescription(undefined)).toBe("");
  });
});

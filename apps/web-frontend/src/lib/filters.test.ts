import { describe, expect, it } from "vitest";
import { activeFilterCount, apiQuery, filterHref, filtersQuery, parseFilters, shownPages } from "./filters";

describe("filters <-> URL", () => {
  it("parses every filter from the search params", () => {
    expect(
      parseFilters({
        q: "  petit prince ",
        author: "Mongo Beti",
        language: "fr",
        format: "POCKET",
        minPrice: "2000",
        maxPrice: "5000",
        inStock: "true",
        sort: "price_asc",
        page: "3",
        category: "classiques",
      }),
    ).toEqual({
      q: "petit prince",
      author: "Mongo Beti",
      language: "fr",
      format: "POCKET",
      minPrice: 2000,
      maxPrice: 5000,
      inStock: true,
      sort: "price_asc",
      page: 3,
      category: "classiques",
    });
  });

  it("drops invalid values instead of failing", () => {
    expect(
      parseFilters({ format: "EBOOK", language: "French", minPrice: "-5", maxPrice: "abc", sort: "best", page: "0", inStock: "no", q: "" }),
    ).toEqual({ page: 1 });
    expect(parseFilters({ page: "2.5" })).toEqual({ page: 1 });
    expect(parseFilters({ inStock: "false" })).toEqual({ page: 1 });
  });

  it("takes the first value of a repeated parameter", () => {
    expect(parseFilters({ language: ["en", "fr"] })).toEqual({ page: 1, language: "en" });
  });

  it("serialises in a stable order and leaves defaults out", () => {
    expect(filtersQuery({ page: 1 })).toBe("");
    expect(filtersQuery({ sort: "newest", q: "achebe", page: 2, inStock: false })).toBe("?q=achebe&sort=newest&page=2");
    expect(filtersQuery({ author: "Ngũgĩ wa Thiong'o", page: 1 })).toBe("?author=Ng%C5%A9g%C4%A9+wa+Thiong%27o");
  });

  it("round-trips", () => {
    const f = { q: "ville cruelle", language: "fr", format: "PAPERBACK" as const, minPrice: 1000, inStock: true, sort: "newest" as const, page: 2 };
    const query = filtersQuery(f);
    expect(parseFilters(Object.fromEntries(new URLSearchParams(query)))).toEqual(f);
  });

  it("a filter change goes back to page 1; a page link keeps the filters", () => {
    const f = parseFilters({ language: "en", page: "4", from: "2" });
    expect(filterHref("/c/jeunesse", f, { format: "HARDCOVER" })).toBe("/c/jeunesse?language=en&format=HARDCOVER");
    expect(filterHref("/c/jeunesse", f, { language: undefined })).toBe("/c/jeunesse");
    expect(filterHref("/c/jeunesse", f, { page: 5 })).toBe("/c/jeunesse?language=en&page=5");
  });

  it("'Load more' stacks pages from..page, at most 5", () => {
    expect(shownPages(parseFilters({ page: "3" }))).toEqual([3]);
    expect(shownPages(parseFilters({ page: "3", from: "1" }))).toEqual([1, 2, 3]);
    expect(shownPages(parseFilters({ page: "9", from: "1" }))).toEqual([5, 6, 7, 8, 9]);
    expect(parseFilters({ page: "2", from: "2" }).from).toBeUndefined(); // from must be before page
    expect(parseFilters({ page: "2", from: "x" }).from).toBeUndefined();
  });

  it("builds the gateway query for one page", () => {
    const f = parseFilters({ q: "fanon", inStock: "1" });
    expect(apiQuery(f, 2, "histoire-societe")).toMatchObject({ q: "fanon", inStock: true, category: "histoire-societe", page: 2, pageSize: 24 });
  });

  it("counts active filters for the mobile button", () => {
    expect(activeFilterCount(parseFilters({ q: "x", sort: "newest" }))).toBe(0);
    expect(activeFilterCount(parseFilters({ language: "fr", minPrice: "100", maxPrice: "900", inStock: "true" }))).toBe(3);
  });
});

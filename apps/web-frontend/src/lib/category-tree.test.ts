import type { CatalogCategory } from "@repo/contracts";
import { describe, expect, it } from "vitest";
import { buildTree, categoryOptions, nextSortOrder, reorder } from "./category-tree";

const cat = (id: string, sortOrder: number, parentId?: string): CatalogCategory => ({
  id,
  nameFr: id.toUpperCase(),
  nameEn: id,
  slug: id,
  sortOrder,
  ...(parentId && { parentId }),
});

describe("category tree", () => {
  it("builds two levels in sortOrder, ties broken by French name", () => {
    const tree = buildTree([cat("b", 1), cat("a", 0), cat("b2", 1, "b"), cat("b1", 0, "b"), cat("c", 1), cat("a1", 0, "a")]);
    expect(tree.map((t) => [t.id, t.children.map((c) => c.id)])).toEqual([
      ["a", ["a1"]],
      ["b", ["b1", "b2"]],
      ["c", []],
    ]);
  });
});

describe("reorder", () => {
  const sibs = [cat("a", 0), cat("b", 1), cat("c", 2)];

  it("moving up or down swaps two neighbours: two PATCHes", () => {
    expect(reorder(sibs, "b", -1)).toEqual([
      { id: "b", sortOrder: 0 },
      { id: "a", sortOrder: 1 },
    ]);
    expect(reorder(sibs, "b", 1)).toEqual([
      { id: "c", sortOrder: 1 },
      { id: "b", sortOrder: 2 },
    ]);
  });

  it("the first cannot go up, the last cannot go down, unknown ids do nothing", () => {
    expect(reorder(sibs, "a", -1)).toEqual([]);
    expect(reorder(sibs, "c", 1)).toEqual([]);
    expect(reorder(sibs, "x", 1)).toEqual([]);
  });

  it("gaps and duplicate numbers are renumbered 0..n-1 (only the changed ones are sent)", () => {
    const messy = [cat("a", 0), cat("b", 5), cat("c", 5), cat("d", 9)];
    expect(reorder(messy, "d", -1)).toEqual([
      { id: "b", sortOrder: 1 },
      { id: "d", sortOrder: 2 },
      { id: "c", sortOrder: 3 },
    ]);
  });

  it("a new category goes after its last sibling", () => {
    expect(nextSortOrder(sibs)).toBe(3);
    expect(nextSortOrder([])).toBe(0);
  });
});

it("select options name the shelf of each sub-category", () => {
  expect(categoryOptions([cat("b1", 0, "b"), cat("b", 0)], "fr")).toEqual([
    { value: "b", label: "B" },
    { value: "b1", label: "B › B1" },
  ]);
});

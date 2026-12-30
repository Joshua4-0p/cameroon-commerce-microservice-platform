import type { ShippingTreeNodeView } from "@repo/contracts";
import type { LocationLevel } from "@repo/contracts/constants";
import { describe, expect, it } from "vitest";
import { buildShippingTree, countAt, fallbackOf, parseRateForm, rateDisplay, rateNeverApplies, searchTree } from "./shipping-tree";

type Own = { fee: number; min?: number; max?: number; isActive?: boolean };
const rows: ShippingTreeNodeView[] = [];
/** Adds a node; `own` = its rate; the effective rate is computed like the backend (nearest active rate on an active node). */
function add(id: string, level: LocationLevel, parentId: string | undefined, own?: Own, opts: { nameEn?: string; isActive?: boolean } = {}) {
  const location = { id, name: id, nameEn: opts.nameEn, level, parentId, isActive: opts.isActive ?? true, sortOrder: 0 };
  const rate = own && { locationId: id, feeXaf: own.fee, etaMinDays: own.min ?? 1, etaMaxDays: own.max ?? 2, isActive: own.isActive ?? true, updatedAt: "" };
  const parent = rows.find((r) => r.location.id === parentId);
  const applies = rate && rate.isActive && location.isActive;
  const effective = applies
    ? { feeXaf: rate.feeXaf, etaMinDays: rate.etaMinDays, etaMaxDays: rate.etaMaxDays, locationId: id, level, name: id, inherited: false }
    : parent?.effective && { ...parent.effective, inherited: true };
  rows.push({ location, rate, effective });
}
add("Cameroun", "COUNTRY", undefined, { fee: 3000, min: 3, max: 7 });
add("Littoral", "REGION", "Cameroun");
add("Wouri", "DIVISION", "Littoral");
add("Douala", "CITY", "Wouri", { fee: 1500 });
add("Douala Ve", "SUBDIVISION", "Wouri");
add("Douala VIe", "SUBDIVISION", "Wouri");
add("Manoka", "CITY", "Douala VIe");
add("Bonamoussadi", "QUARTER", "Douala", { fee: 1000 });
add("Akwa", "QUARTER", "Douala");
add("Bépanda", "QUARTER", "Douala", { fee: 1200 }, { isActive: false });
add("Makepe", "QUARTER", "Douala", { fee: 900, isActive: false });
add("Extrême-Nord", "REGION", "Cameroun", undefined, { nameEn: "Far North" });

const { roots, byId } = buildShippingTree(rows, "fr");
const at = (id: string) => byId.get(id)!;

describe("effective vs inherited label", () => {
  it("own rate where one is set (the national default included)", () => {
    expect(rateDisplay(at("Douala").view, byId).shown).toEqual({ kind: "own", fee: 1500, min: 1, max: 2 });
    expect(rateDisplay(at("Bonamoussadi").view, byId).shown).toMatchObject({ kind: "own", fee: 1000 });
    expect(rateDisplay(at("Cameroun").view, byId).shown).toEqual({ kind: "own", fee: 3000, min: 3, max: 7 });
  });

  it("otherwise the rate of the nearest ancestor that has one, named", () => {
    expect(rateDisplay(at("Akwa").view, byId).shown).toEqual({ kind: "inherited", fee: 1500, min: 1, max: 2, from: at("Douala").view.location });
    expect(rateDisplay(at("Manoka").view, byId).shown).toMatchObject({ kind: "inherited", fee: 3000, min: 3, max: 7, from: { name: "Cameroun" } });
  });

  it("an own rate that does not apply is flagged: place deactivated, or rate switched off", () => {
    expect(rateDisplay(at("Bépanda").view, byId)).toMatchObject({ shown: { kind: "inherited", fee: 1500 }, ignored: "locationOff" });
    expect(rateDisplay(at("Makepe").view, byId)).toMatchObject({ shown: { kind: "inherited", fee: 1500 }, ignored: "rateOff" });
    expect(rateDisplay(at("Akwa").view, byId).ignored).toBeUndefined();
  });

  it("no rate anywhere", () => {
    expect(rateDisplay({ location: at("Akwa").view.location }).shown).toEqual({ kind: "none" });
  });

  it("removing a rate falls back to the parent's effective rate", () => {
    expect(fallbackOf(at("Douala"))).toMatchObject({ feeXaf: 3000, name: "Cameroun" });
    expect(fallbackOf(at("Bonamoussadi"))).toMatchObject({ feeXaf: 1500, name: "Douala" });
    expect(fallbackOf(at("Cameroun"))).toBeUndefined();
  });
});

describe("tree", () => {
  it("built from the flat list, one root, cities counted at every depth", () => {
    expect(roots.map((r) => r.view.location.id)).toEqual(["Cameroun"]);
    expect(at("Wouri").children.map((c) => c.view.location.id)).toEqual(["Douala", "Douala Ve", "Douala VIe"]);
    expect(countAt(at("Wouri"), "CITY")).toBe(2); // Douala + Manoka (under a sub-division)
    expect(countAt(at("Littoral"), "CITY")).toBe(2);
  });

  it("a sub-division beside a division-wide city gets no rate editor, unless it has towns of its own", () => {
    expect(rateNeverApplies(at("Douala Ve"))).toBe(true);
    expect(rateNeverApplies(at("Douala VIe"))).toBe(false); // its rate would apply to Manoka
    expect(rateNeverApplies(at("Douala"))).toBe(false);
  });

  it("search by French or English name, accents ignored; ancestors are opened", () => {
    expect(searchTree(byId, "  ")).toBeNull();
    const s = searchTree(byId, "bepanda")!;
    expect([...s.matches]).toEqual(["Bépanda"]);
    expect([...s.open].sort()).toEqual(["Cameroun", "Douala", "Littoral", "Wouri"]);
    expect([...searchTree(byId, "far north")!.matches]).toEqual(["Extrême-Nord"]);
  });
});

describe("inline rate editor validation", () => {
  it("whole FCFA ≥ 0, whole days, minimum ≤ maximum", () => {
    expect(parseRateForm({ fee: "1 500", min: "1", max: "2" })).toEqual({ ok: true, value: { feeXaf: 1500, etaMinDays: 1, etaMaxDays: 2 } });
    expect(parseRateForm({ fee: "0", min: "0", max: "0" })).toMatchObject({ ok: true }); // free delivery, same day
    expect(parseRateForm({ fee: "1500.5", min: "1", max: "2" })).toEqual({ ok: false, errors: { fee: "number" } });
    expect(parseRateForm({ fee: "-1", min: "1", max: "2" })).toEqual({ ok: false, errors: { fee: "number" } });
    expect(parseRateForm({ fee: "", min: "", max: "" })).toEqual({ ok: false, errors: { fee: "number", min: "number", max: "number" } });
    expect(parseRateForm({ fee: "1000001", min: "1", max: "91" })).toEqual({ ok: false, errors: { fee: "tooBig", max: "tooBig" } });
    expect(parseRateForm({ fee: "1000", min: "3", max: "2" })).toEqual({ ok: false, errors: { max: "order" } });
  });
});

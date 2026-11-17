import type { LocationNode } from "@repo/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cityOptions, EMPTY_LOCATION, type LocationValue, locName, parseShipTo, pickLocation, quoteInput, quoteTrigger, setQuarter, shipToCookie } from "./locations";

const node = (id: string, parentId: string, name = id, nameEn?: string): LocationNode => ({ id, parentId, name, nameEn, level: "QUARTER", isActive: true, sortOrder: 0 });

// Douala sits directly under Wouri; Douala Ve is a sibling sub-division; Dschang city hangs under the Dschang sub-division.
const douala: LocationValue = { regionId: "littoral", divisionId: "wouri", subdivisionId: "", cityId: "douala", quarterId: "bona", quarterText: "Bonamoussadi" };

describe("cascading selects", () => {
  it("changing a parent clears everything below it", () => {
    expect(pickLocation(douala, "region", { id: "ouest" })).toEqual({ ...EMPTY_LOCATION, regionId: "ouest" });
    expect(pickLocation(douala, "division", { id: "moungo" })).toEqual({ ...EMPTY_LOCATION, regionId: "littoral", divisionId: "moungo" });
    expect(pickLocation(douala, "city", { id: "manoka", parentId: "douala6" })).toEqual({ ...douala, cityId: "manoka", subdivisionId: "douala6", quarterId: "", quarterText: "" });
    expect(pickLocation(douala, "region", null)).toEqual(EMPTY_LOCATION);
  });

  it("the sub-division is optional: a city directly under the division keeps whatever sub-division was chosen", () => {
    const noSub = pickLocation({ ...douala, cityId: "", quarterId: "", quarterText: "" }, "city", { id: "douala", parentId: "wouri" });
    expect(noSub.subdivisionId).toBe("");
    const withHint = pickLocation({ ...douala, subdivisionId: "douala5", cityId: "" }, "city", { id: "douala", parentId: "wouri" });
    expect(withHint.subdivisionId).toBe("douala5");
  });

  it("picking a city fills in the sub-division it hangs under", () => {
    const v = { ...EMPTY_LOCATION, regionId: "ouest", divisionId: "menoua" };
    expect(pickLocation(v, "city", { id: "dschang-city", parentId: "dschang-sub" })).toMatchObject({ subdivisionId: "dschang-sub", cityId: "dschang-city" });
  });

  it("changing the sub-division clears the city unless it is still valid there", () => {
    expect(pickLocation(douala, "subdivision", { id: "douala5" }, { keepCity: true })).toEqual({ ...douala, subdivisionId: "douala5" });
    expect(pickLocation(douala, "subdivision", { id: "douala5" })).toEqual({ ...douala, subdivisionId: "douala5", cityId: "", quarterId: "", quarterText: "" });
  });

  it("a sub-division narrows the city list (keeping the division-wide city), except in the compact picker", () => {
    const cities = [node("douala", "wouri"), node("manoka", "douala6"), node("other", "douala3")];
    const v = { ...EMPTY_LOCATION, regionId: "littoral", divisionId: "wouri", subdivisionId: "douala6", cityId: "manoka" };
    expect(cityOptions(cities, v).map((c) => c.id)).toEqual(["douala", "manoka"]);
    expect(cityOptions(cities, { ...v, subdivisionId: "" }).map((c) => c.id)).toEqual(["douala", "manoka", "other"]);
    // the product page picker has no sub-division select: a sub-division filled in by the last city pick must not hide the others
    expect(cityOptions(cities, v, true).map((c) => c.id)).toEqual(["douala", "manoka", "other"]);
  });

  it("a typed quarter keeps the text; a name from the list (case, accents, spaces ignored) carries its id", () => {
    const quarters = [node("bona", "douala", "Bonamoussadi"), node("bep", "douala", "Bépanda"), node("bue", "fako", "Buéa", "Buea")];
    const v = { ...douala, quarterId: "", quarterText: "" };
    expect(setQuarter(v, "Ndogpassi", quarters, "fr")).toEqual({ ...v, quarterText: "Ndogpassi", quarterId: "" });
    expect(setQuarter(v, "  bepanda ", quarters, "fr")).toMatchObject({ quarterText: "  bepanda ", quarterId: "bep" });
    expect(setQuarter(v, "Buea", quarters, "en").quarterId).toBe("bue");
    // editing a picked name back into free text drops the id
    expect(setQuarter({ ...v, quarterId: "bona", quarterText: "Bonamoussadi" }, "Bonamoussadi 2", quarters, "fr").quarterId).toBe("");
  });

  it("names follow the page's language when an English name exists", () => {
    expect(locName({ name: "Extrême-Nord", nameEn: "Far North" }, "en")).toBe("Far North");
    expect(locName({ name: "Extrême-Nord", nameEn: "Far North" }, "fr")).toBe("Extrême-Nord");
    expect(locName({ name: "Douala" }, "en")).toBe("Douala");
  });
});

describe("live quote input", () => {
  it("nothing to quote before the region; then only what is chosen, parents first", () => {
    expect(quoteInput(EMPTY_LOCATION)).toBeNull();
    expect(quoteInput({ ...EMPTY_LOCATION, regionId: "littoral" })).toEqual({ regionId: "littoral" });
    expect(quoteInput({ ...douala, quarterId: "", quarterText: "" })).toEqual({ regionId: "littoral", divisionId: "wouri", cityId: "douala" });
  });

  it("a picked quarter goes by id, a typed one by its trimmed text", () => {
    expect(quoteInput(douala)).toEqual({ regionId: "littoral", divisionId: "wouri", cityId: "douala", quarterId: "bona" });
    expect(quoteInput({ ...douala, quarterId: "", quarterText: "  Ndogpassi " })).toMatchObject({ quarterText: "Ndogpassi" });
    expect(quoteInput({ ...douala, quarterId: "", quarterText: "   " })).not.toHaveProperty("quarterText");
    expect(quoteInput({ ...douala, subdivisionId: "douala5" })).toMatchObject({ subdivisionId: "douala5" });
  });
});

describe("debounced quote trigger", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("fires once, 400 ms after the last change, with the latest address", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const trigger = quoteTrigger(run);
    trigger.push("a");
    vi.advanceTimersByTime(300);
    trigger.push("b");
    vi.advanceTimersByTime(399);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledOnce();
    const [key, isCurrent] = run.mock.calls[0];
    expect(key).toBe("b");
    expect(isCurrent()).toBe(true);
    trigger.push("c"); // the address changed while "b" was being quoted: its answer is dropped
    expect(isCurrent()).toBe(false);
  });

  it("an emptied address or an unmount cancels the pending quote", () => {
    vi.useFakeTimers();
    const run = vi.fn();
    const trigger = quoteTrigger(run, 400);
    trigger.push("a");
    trigger.push("");
    trigger.push("b");
    trigger.cancel();
    vi.advanceTimersByTime(1000);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("product page 'deliver to' cookie", () => {
  it("round-trips a city choice and refuses anything malformed", () => {
    const value = shipToCookie(douala).split(";")[0].split("=")[1];
    expect(parseShipTo(value)).toEqual(douala);
    expect(parseShipTo(decodeURIComponent(value))).toEqual(douala); // already decoded by the server's cookie parser
    expect(parseShipTo(undefined)).toBeNull();
    expect(parseShipTo("not json")).toBeNull();
    expect(parseShipTo(JSON.stringify({ ...douala, cityId: "" }))).toBeNull(); // a city at least
    expect(parseShipTo(JSON.stringify({ ...douala, quarterText: 42 }))).toBeNull();
    expect(parseShipTo(JSON.stringify({ ...douala, regionId: "x".repeat(101) }))).toBeNull();
  });
});

import { addressSchema, type SavedAddress } from "@repo/contracts";
import { describe, expect, it } from "vitest";
import { type AddressFormValue, addressApiErrors, addressErrors, emptyAddress, fromSaved, issueFields, toAddressBody } from "./address";

const valid: AddressFormValue = {
  regionId: "littoral",
  divisionId: "wouri",
  subdivisionId: "",
  cityId: "douala",
  quarterId: "bona",
  quarterText: "Bonamoussadi",
  label: "Maison",
  recipientName: "Awa Ngono",
  phone: "699887766",
  landmark: "Face à la pharmacie",
  isDefault: false,
};

/** The schema's verdict per field, to check the zod-free rules against the real thing. */
const schemaFields = (v: AddressFormValue) => {
  const r = addressSchema.safeParse(toAddressBody(v));
  return r.success ? [] : [...new Set(r.error.issues.map((i) => String(i.path[0])))].sort();
};

describe("address form validation (same rules as addressSchema)", () => {
  const cases: [string, Partial<AddressFormValue>, string[]][] = [
    ["valid, picked quarter", {}, []],
    ["valid, typed quarter", { quarterId: "", quarterText: "Ndogpassi" }, []],
    ["landmark required", { landmark: "" }, ["landmark"]],
    ["landmark of blanks", { landmark: "    " }, ["landmark"]],
    ["landmark too short", { landmark: "ab" }, ["landmark"]],
    ["landmark of 3 is fine", { landmark: "Gare" }, []],
    ["landmark too long", { landmark: "x".repeat(201) }, ["landmark"]],
    ["phone: 8 digits", { phone: "69988776" }, ["recipientPhone"]],
    ["phone: empty", { phone: "" }, ["recipientPhone"]],
    ["phone: letters", { phone: "69988776a" }, ["recipientPhone"]],
    ["recipient name required", { recipientName: "  " }, ["recipientName"]],
    ["quarter: picked or typed", { quarterId: "", quarterText: " " }, ["quarterText"]],
    ["quarter text too long", { quarterId: "", quarterText: "q".repeat(101) }, ["quarterText"]],
    ["city required", { cityId: "" }, ["cityId"]],
    ["division required", { divisionId: "" }, ["divisionId"]],
    ["label too long", { label: "l".repeat(41) }, ["label"]],
    ["blank label is fine", { label: "   " }, []],
  ];
  it.each(cases)("%s", (_, patch, expected) => {
    const v = { ...valid, ...patch };
    expect([...addressErrors(v)].sort()).toEqual(expected);
    expect(schemaFields(v)).toEqual(expected);
  });

  it("the body: E.164 phone, trimmed texts, a picked quarter by id only, blanks omitted", () => {
    expect(toAddressBody({ ...valid, label: " ", landmark: "  Face à la pharmacie " })).toEqual({
      recipientName: "Awa Ngono",
      recipientPhone: "+237699887766",
      regionId: "littoral",
      divisionId: "wouri",
      cityId: "douala",
      quarterId: "bona",
      landmark: "Face à la pharmacie",
      isDefault: false,
      label: undefined,
      subdivisionId: undefined,
      quarterText: undefined,
    });
    expect(toAddressBody({ ...valid, quarterId: "", quarterText: " Ndogpassi " })).toMatchObject({ quarterId: undefined, quarterText: "Ndogpassi" });
  });

  it("a new address is addressed to the signed-in customer by default", () => {
    expect(emptyAddress({ fullName: "Awa Ngono", phone: "+237699887766" })).toMatchObject({ recipientName: "Awa Ngono", phone: "699887766", landmark: "" });
    expect(emptyAddress(null)).toMatchObject({ recipientName: "", phone: "" });
  });

  it("a saved address comes back into the form (quarter name in the page's language, or the typed text)", () => {
    const loc = (id: string, name: string, nameEn?: string) => ({ id, name, nameEn, level: "CITY" as const, isActive: true, sortOrder: 0 });
    const saved: SavedAddress = {
      id: "a1",
      recipientName: "Awa Ngono",
      recipientPhone: "+237699887766",
      region: loc("littoral", "Littoral"),
      division: loc("wouri", "Wouri"),
      city: loc("douala", "Douala"),
      quarter: loc("bona", "Bonamoussadi"),
      landmark: "Face à la pharmacie",
      isDefault: true,
      createdAt: "",
      updatedAt: "",
    };
    expect(fromSaved(saved, "fr")).toEqual({ ...valid, label: "", isDefault: true });
    expect(fromSaved({ ...saved, quarter: undefined, quarterText: "Ndogpassi" }, "en")).toMatchObject({ quarterId: "", quarterText: "Ndogpassi" });
  });

  it("API issues land on the form fields", () => {
    expect(issueFields([{ path: ["landmark"] }, { path: ["recipientPhone"] }, { path: ["quarterId"] }, { path: ["whatever"] }])).toEqual(["quarterText", "landmark", "recipientPhone"]);
  });

  it("a service error lands on the field its prefix names, whatever the wording", () => {
    // the backend's current texts (order-service shipping.ts / addresses.ts) get precise texts
    expect(addressApiErrors({ message: "quarterId: this place is no longer available, pick another one", fields: { quarterId: "PLACE_UNAVAILABLE" } })).toEqual({ fields: ["quarterText"], places: { quarterText: "unavailable" } });
    expect(addressApiErrors({ message: "cityId: does not match the rest of the address", fields: { cityId: "PLACE_MISMATCH" } })).toEqual({ fields: ["cityId"], places: { cityId: "mismatch" } });
    expect(addressApiErrors({ message: "divisionId: unknown location", fields: { divisionId: "PLACE_UNKNOWN" } })).toEqual({ fields: ["divisionId"], places: { divisionId: "unavailable" } });
    // reworded or new reasons: same field, generic place text; non-place fields get their own field text
    expect(addressApiErrors({ message: "subdivisionId: ce lieu est désactivé" })).toEqual({ fields: ["cityId"], places: { cityId: "place" } });
    expect(addressApiErrors({ message: "regionId: Invalid uuid; landmark: Too small" })).toEqual({ fields: ["regionId", "landmark"], places: { regionId: "place" } });
    // gateway zod issues win; anything without a known field prefix is a form-level error
    expect(addressApiErrors({ message: "Bad Request", issues: [{ path: ["recipientPhone"] }] })).toEqual({ fields: ["recipientPhone"], places: {} });
    expect(addressApiErrors({ message: "Error: something broke" })).toEqual({ fields: [], places: {} });
    expect(addressApiErrors({ message: ["a", "b"] })).toEqual({ fields: [], places: {} });
  });
});

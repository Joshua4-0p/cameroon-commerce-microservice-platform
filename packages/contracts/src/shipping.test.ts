import { describe, expect, it } from "vitest";
import {
  addressSchema,
  bulkShippingRateSchema,
  createLocationSchema,
  listLocationsQuerySchema,
  shippingQuoteSchema,
  updateLocationSchema,
  upsertShippingRateSchema,
} from "./shipping";

const address = {
  recipientName: " Awa Ngono ",
  recipientPhone: "6 71 23 45 67",
  regionId: "r",
  divisionId: "d",
  cityId: "c",
  quarterId: "q",
  landmark: " Derrière la station Total ",
};
const paths = (r: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) => r.error?.issues.map((i) => i.path.join(".")) ?? [];

describe("address (G10, U3)", () => {
  it("normalises the recipient phone to E.164 and trims; blank optional fields are dropped", () => {
    const a = addressSchema.parse({ ...address, label: "", subdivisionId: "", quarterText: "  " });
    expect(a).toMatchObject({ recipientName: "Awa Ngono", recipientPhone: "+237671234567", landmark: "Derrière la station Total", isDefault: false });
    expect(a.label).toBeUndefined();
    expect(a.subdivisionId).toBeUndefined();
    expect(a.quarterText).toBeUndefined();
    expect(addressSchema.parse({ ...address, subdivisionId: null }).subdivisionId).toBeUndefined();
  });

  it("requires a landmark, a valid Cameroon phone and the quarter (picked or typed)", () => {
    expect(paths(addressSchema.safeParse({ ...address, landmark: "  " }))).toEqual(["landmark"]);
    expect(paths(addressSchema.safeParse({ ...address, landmark: undefined }))).toEqual(["landmark"]);
    expect(paths(addressSchema.safeParse({ ...address, recipientPhone: "67123456" }))).toEqual(["recipientPhone"]);
    expect(paths(addressSchema.safeParse({ ...address, quarterId: undefined }))).toEqual(["quarterText"]);
    expect(addressSchema.safeParse({ ...address, quarterId: undefined, quarterText: "Bonamoussadi" }).success).toBe(true);
    expect(paths(addressSchema.safeParse({ ...address, cityId: undefined }))).toEqual(["cityId"]);
  });
});

describe("shipping quote request", () => {
  it("works from the region onward (live quote while the form is filled)", () => {
    expect(shippingQuoteSchema.safeParse({ regionId: "r" }).success).toBe(true);
    expect(shippingQuoteSchema.safeParse({ regionId: "r", divisionId: "d", cityId: "c", quarterText: "Akwa" }).success).toBe(true);
    expect(shippingQuoteSchema.safeParse({}).success).toBe(false);
  });
  it("a deeper field needs the ones it hangs under", () => {
    expect(paths(shippingQuoteSchema.safeParse({ regionId: "r", cityId: "c" }))).toEqual(["divisionId"]);
    expect(paths(shippingQuoteSchema.safeParse({ regionId: "r", divisionId: "d", quarterText: "Akwa" }))).toEqual(["cityId"]);
  });
});

describe("admin schemas", () => {
  it("rates: integer XAF, ETA range in order, active by default", () => {
    expect(upsertShippingRateSchema.parse({ locationId: "l", feeXaf: 1500, etaMinDays: 1, etaMaxDays: 2 })).toMatchObject({ isActive: true });
    expect(paths(upsertShippingRateSchema.safeParse({ locationId: "l", feeXaf: 1500, etaMinDays: 3, etaMaxDays: 2 }))).toEqual(["etaMaxDays"]);
    expect(upsertShippingRateSchema.safeParse({ locationId: "l", feeXaf: 1500.5, etaMinDays: 1, etaMaxDays: 2 }).success).toBe(false);
    expect(upsertShippingRateSchema.safeParse({ locationId: "l", feeXaf: -1, etaMinDays: 1, etaMaxDays: 2 }).success).toBe(false);
    expect(bulkShippingRateSchema.safeParse({ parentId: "p", level: "CITY", feeXaf: 1200, etaMinDays: 1, etaMaxDays: 3 }).success).toBe(true);
    expect(bulkShippingRateSchema.safeParse({ parentId: "p", level: "REGION", feeXaf: 1200, etaMinDays: 1, etaMaxDays: 3 }).success).toBe(false);
  });
  it("locations: admins add sub-divisions, cities and quarters only; a patch needs a field; nameEn '' or null clears", () => {
    expect(createLocationSchema.safeParse({ parentId: "p", level: "QUARTER", name: " Bonamoussadi " }).data?.name).toBe("Bonamoussadi");
    expect(createLocationSchema.safeParse({ parentId: "p", level: "REGION", name: "X" }).success).toBe(false);
    expect(updateLocationSchema.safeParse({}).success).toBe(false);
    expect(updateLocationSchema.parse({ nameEn: "" })).toEqual({ nameEn: null });
    expect(updateLocationSchema.parse({ isActive: false })).toEqual({ isActive: false });
  });
  it("location list: level needs a parent", () => {
    expect(listLocationsQuerySchema.parse({})).toEqual({});
    expect(listLocationsQuerySchema.safeParse({ level: "CITY" }).success).toBe(false);
    expect(listLocationsQuerySchema.parse({ parentId: "p", level: "CITY" })).toEqual({ parentId: "p", level: "CITY" });
  });
});

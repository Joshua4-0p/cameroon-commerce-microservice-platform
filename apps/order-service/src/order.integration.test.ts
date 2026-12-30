// Locations, shipping quotes, rates and the address book against the dev DB (CI: a Neon branch).
// A tagged test region is hung under the real root (created if missing) and everything is deleted afterwards.
import { status } from "@grpc/grpc-js";
import { RpcException } from "@nestjs/microservices";
import { ERROR_DETAILS_KEY, type order } from "@repo/proto";
import { PrismaService } from "@repo/service-kit";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AddressController } from "./addresses";
import { slugify } from "./common";
import { LocationController } from "./locations";
import { type SeedNode, seedTree } from "./seed-locations";
import { ShippingController } from "./shipping";

const tag = `t${Math.random().toString(36).slice(2, 8)}`;
const actorId = "00000000-0000-7000-8000-0000000000a4";
const userA = `00000000-0000-7000-8000-${tag.padStart(12, "0")}`.slice(0, 36);
const userB = `${userA.slice(0, -1)}${userA.endsWith("b") ? "c" : "b"}`; // never userA

const prisma = new PrismaService();
const locations = new LocationController(prisma);
const shipping = new ShippingController(prisma);
const book = new AddressController(prisma);

const codeOf = (p: Promise<unknown>) =>
  p.then(
    () => "resolved",
    (e: unknown) => (e instanceof RpcException ? (e.getError() as { code: status }).code : e),
  );

/** The service error ({code, message}) a call rejects with. */
const errorOf = (p: Promise<unknown>) =>
  p.then(
    () => undefined,
    (e: unknown) => {
      if (!(e instanceof RpcException)) return e;
      const err = e.getError() as { code: status; message: string; metadata?: { get(k: string): unknown[] } };
      const raw = err.metadata?.get(ERROR_DETAILS_KEY)[0];
      return { code: err.code, message: err.message, details: raw ? (JSON.parse(String(raw)) as Record<string, unknown>) : undefined };
    },
  );

const created: string[] = []; // location ids, parents first
let rootId = "";
let ownRoot = false;
let ownRootRate = false;
let DEFAULT = 0;
const ids: Record<string, string> = {};

/** Inserts a node directly (regions/divisions cannot be created through the API). */
async function insert(key: string, level: "REGION" | "DIVISION" | "SUBDIVISION" | "CITY" | "QUARTER", parentId: string, name = `${key} ${tag}`, isActive = true) {
  const n = await prisma.db.location.create({ data: { name, slug: slugify(name), level, parentId, isActive } });
  created.push(n.id);
  return (ids[key] = n.id);
}
const setRate = (locationId: string, feeXaf: number, isActive = true, etaMinDays = 1, etaMaxDays = 2) =>
  shipping.upsertShippingRate({ locationId, feeXaf, etaMinDays, etaMaxDays, isActive, actorId });
const quote = (a: Partial<order.AddressLocation>) => shipping.getShippingQuote({ regionId: ids.R, ...a });

beforeAll(async () => {
  if (!process.env.DATABASE_URL) return;
  let root = await prisma.db.location.findFirst({ where: { parentId: null, level: "COUNTRY" }, include: { shippingRate: true } });
  if (!root) {
    root = { ...(await prisma.db.location.create({ data: { name: "Cameroun", slug: "cameroun", level: "COUNTRY" } })), shippingRate: null };
    ownRoot = true;
  }
  rootId = root.id;
  if (!root.shippingRate?.isActive) {
    ownRootRate = !root.shippingRate;
    if (ownRootRate) await prisma.db.shippingRate.create({ data: { locationId: rootId, feeXaf: 3000, etaMinDays: 3, etaMaxDays: 7 } });
  }
  DEFAULT = (await prisma.db.shippingRate.findUniqueOrThrow({ where: { locationId: rootId } })).feeXaf;

  //  root > R (no rate) > D (2000) > S (no rate) > C (1500) > Q "Bépanda Lac" (1000), QI (inactive, 500)
  //                         D > S2 (no children) ; D > CD (city directly under the division, no rate)
  //                     R > D2 (no rate) > C2 (no rate)
  await insert("R", "REGION", rootId, `zz Test ${tag}`);
  await insert("D", "DIVISION", ids.R);
  await insert("S", "SUBDIVISION", ids.D);
  await insert("C", "CITY", ids.S);
  await insert("Q", "QUARTER", ids.C, `Bépanda Lac ${tag}`);
  await insert("QI", "QUARTER", ids.C, `Old ${tag}`, false);
  await insert("S2", "SUBDIVISION", ids.D, `Big Ier ${tag}`);
  await insert("CD", "CITY", ids.D, `Big ${tag}`);
  await insert("D2", "DIVISION", ids.R);
  await insert("C2", "CITY", ids.D2);
  await setRate(ids.D, 2000, true, 2, 4);
  await setRate(ids.C, 1500);
  await setRate(ids.Q, 1000);
  await setRate(ids.QI, 500);
});

afterAll(async () => {
  if (!process.env.DATABASE_URL) return;
  const all = [...created].reverse();
  await prisma.db.address.deleteMany({ where: { userId: { in: [userA, userB] } } });
  await prisma.db.shippingRate.deleteMany({ where: { locationId: { in: all } } });
  await prisma.db.ordersAuditLog.deleteMany({ where: { entityId: { in: all } } });
  for (const id of all) await prisma.db.location.deleteMany({ where: { id } }); // children first
  if (ownRootRate) await prisma.db.shippingRate.deleteMany({ where: { locationId: rootId } });
  if (ownRoot) await prisma.db.location.delete({ where: { id: rootId } });
  await prisma.onModuleDestroy();
});

describe.skipIf(!process.env.DATABASE_URL)("order-service against the database", () => {
  describe("GetShippingQuote: the walk on real data", () => {
    it("a picked quarter with its own rate", async () => {
      expect(await quote({ divisionId: ids.D, subdivisionId: ids.S, cityId: ids.C, quarterId: ids.Q })).toMatchObject({
        feeXaf: 1000,
        etaMinDays: 1,
        etaMaxDays: 2,
        matched: { id: ids.Q, level: "QUARTER" },
      });
    });

    it("a typed quarter matches the tree ignoring case, accents and spaces; unknown text falls back to the city", async () => {
      expect(await quote({ divisionId: ids.D, cityId: ids.C, quarterText: `  BEPANDA lac ${tag.toUpperCase()} ` })).toMatchObject({ feeXaf: 1000, matched: { id: ids.Q } });
      expect(await quote({ divisionId: ids.D, cityId: ids.C, quarterText: "Nulle Part" })).toMatchObject({ feeXaf: 1500, matched: { id: ids.C, level: "CITY" } });
    });

    it("an inactive quarter's rate is skipped (city), an inactive rate is skipped (division), sub-division without rate is skipped", async () => {
      expect(await quote({ divisionId: ids.D, cityId: ids.C, quarterId: ids.QI })).toMatchObject({ feeXaf: 1500, matched: { id: ids.C } });
      await setRate(ids.C, 1500, false);
      expect(await quote({ divisionId: ids.D, cityId: ids.C, quarterText: "Nulle Part" })).toMatchObject({ feeXaf: 2000, etaMinDays: 2, etaMaxDays: 4, matched: { id: ids.D } });
      await setRate(ids.C, 1500, true);
    });

    it("a city directly under its division (Douala-style) takes the division rate; a sibling sub-division is accepted for the rider", async () => {
      expect(await quote({ divisionId: ids.D, cityId: ids.CD })).toMatchObject({ feeXaf: 2000, matched: { id: ids.D } });
      expect(await quote({ divisionId: ids.D, subdivisionId: ids.S2, cityId: ids.CD })).toMatchObject({ feeXaf: 2000 });
    });

    it("no rate on the way: the national default; a region alone (live quote) works too", async () => {
      expect(await quote({ divisionId: ids.D2, cityId: ids.C2 })).toMatchObject({ feeXaf: DEFAULT, matched: { id: rootId, level: "COUNTRY" } });
      expect(await quote({})).toMatchObject({ feeXaf: DEFAULT, matched: { level: "COUNTRY" } });
      expect(await quote({ divisionId: ids.D })).toMatchObject({ feeXaf: 2000 });
    });

    it("ids that do not lie on one path are refused (no cheap quarter glued onto another city)", async () => {
      const bad = [
        { divisionId: ids.D, cityId: ids.CD, quarterId: ids.Q }, // quarter of C under city CD
        { divisionId: ids.D2, cityId: ids.C }, // wrong division
        { divisionId: ids.D, subdivisionId: ids.S2, cityId: ids.C }, // C sits under S, not S2
        { divisionId: ids.D, cityId: ids.Q }, // a quarter sent as the city
        { regionId: rootId, divisionId: ids.D }, // the country sent as the region
        { divisionId: ids.D, cityId: "00000000-0000-7000-8000-000000000000" },
      ];
      for (const a of bad) expect(await codeOf(quote(a)), JSON.stringify(a)).toBe(status.INVALID_ARGUMENT);
    });
  });

  describe("rates: upsert, delete, bulk, tree, audit", () => {
    it("upsert writes the rate and its audit row in one transaction; a failing audit rolls the rate back", async () => {
      const r = await setRate(ids.C2, 1800);
      expect(r).toMatchObject({ locationId: ids.C2, feeXaf: 1800, isActive: true });
      const audit = await prisma.db.ordersAuditLog.findFirst({ where: { entityId: ids.C2, action: "shipping_rate.upsert" } });
      expect(audit).toMatchObject({ actorId, entity: "ShippingRate", before: null, after: { feeXaf: 1800 } });

      // Same controller over a client whose audit insert fails inside the transaction.
      const failing = {
        db: new Proxy(prisma.db, {
          get: (t, k) =>
            k === "$transaction"
              ? (fn: (tx: unknown) => Promise<unknown>) =>
                  t.$transaction((tx) => fn(new Proxy(tx, { get: (x, kk) => (kk === "ordersAuditLog" ? { create: () => Promise.reject(new Error("audit down")) } : Reflect.get(x, kk)) })))
              : Reflect.get(t, k),
        }),
      } as PrismaService;
      await expect(new ShippingController(failing).upsertShippingRate({ locationId: ids.C2, feeXaf: 9999, etaMinDays: 1, etaMaxDays: 1, isActive: true, actorId })).rejects.toThrow("audit down");
      expect((await prisma.db.shippingRate.findUniqueOrThrow({ where: { locationId: ids.C2 } })).feeXaf).toBe(1800);
      expect(await prisma.db.ordersAuditLog.count({ where: { entityId: ids.C2 } })).toBe(1);
    });

    it("deleting a rate falls back to the inherited one; the national default cannot be removed or turned off", async () => {
      await shipping.deleteShippingRate({ locationId: ids.C2, actorId });
      expect(await quote({ divisionId: ids.D2, cityId: ids.C2 })).toMatchObject({ feeXaf: DEFAULT });
      expect(await prisma.db.ordersAuditLog.count({ where: { entityId: ids.C2, action: "shipping_rate.delete" } })).toBe(1);
      expect(await codeOf(shipping.deleteShippingRate({ locationId: ids.C2, actorId }))).toBe(status.NOT_FOUND);
      expect(await codeOf(shipping.deleteShippingRate({ locationId: rootId, actorId }))).toBe(status.FAILED_PRECONDITION);
      expect(await codeOf(setRate(rootId, DEFAULT, false))).toBe(status.FAILED_PRECONDITION);
      expect(await codeOf(setRate("00000000-0000-7000-8000-000000000000", 100))).toBe(status.NOT_FOUND);
    });

    it("set for all cities in this division: every descendant city, one transaction, one audit row; quarters keep theirs", async () => {
      const r = await shipping.setRateForChildren({ parentId: ids.D, level: "CITY", feeXaf: 1200, etaMinDays: 1, etaMaxDays: 3, actorId });
      expect(r.count).toBe(2); // C (under S) and CD (directly under D)
      expect(await quote({ divisionId: ids.D, cityId: ids.CD })).toMatchObject({ feeXaf: 1200, etaMaxDays: 3, matched: { id: ids.CD } });
      expect(await quote({ divisionId: ids.D, cityId: ids.C, quarterId: ids.Q })).toMatchObject({ feeXaf: 1000 });
      const audit = await prisma.db.ordersAuditLog.findMany({ where: { entityId: ids.D, action: "shipping_rate.bulk_set" } });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({ entity: "Location", after: { level: "CITY", feeXaf: 1200, count: 2 } });
      expect((audit[0].before as { replaced: { locationId: string; feeXaf: number }[] }).replaced).toEqual([expect.objectContaining({ locationId: ids.C, feeXaf: 1500 })]);
      expect(await codeOf(shipping.setRateForChildren({ parentId: ids.C, level: "DIVISION", feeXaf: 1, etaMinDays: 1, etaMaxDays: 1, actorId }))).toBe(status.INVALID_ARGUMENT);
      expect(await shipping.setRateForChildren({ parentId: ids.D2, level: "QUARTER", feeXaf: 1, etaMinDays: 1, etaMaxDays: 1, actorId })).toEqual({ count: 0 });
      await setRate(ids.C, 1500, true, 1, 2);
    });

    it("the tree: own rate and effective rate with the ancestor it comes from, inactive nodes included", async () => {
      const { nodes } = await shipping.listShippingTree();
      const byId = new Map(nodes.map((n) => [n.location!.id, n]));
      expect(nodes[0].location).toMatchObject({ id: rootId, level: "COUNTRY" });
      expect(byId.get(ids.R)?.effective).toMatchObject({ feeXaf: DEFAULT, locationId: rootId, inherited: true });
      expect(byId.get(ids.S)?.effective).toMatchObject({ feeXaf: 2000, locationId: ids.D, inherited: true });
      expect(byId.get(ids.C)?.effective).toMatchObject({ feeXaf: 1500, inherited: false });
      expect(byId.get(ids.QI)?.location).toMatchObject({ isActive: false });
      expect(byId.get(ids.QI)?.rate).toMatchObject({ feeXaf: 500 });
      expect(byId.get(ids.QI)?.effective).toMatchObject({ feeXaf: 1500, locationId: ids.C, inherited: true });
      const order = nodes.map((n) => n.location!.id);
      expect(order.indexOf(ids.R)).toBeLessThan(order.indexOf(ids.D));
      expect(order.indexOf(ids.D)).toBeLessThan(order.indexOf(ids.Q));
    });
  });

  describe("location tree: reads and admin CRUD", () => {
    it("lists the root, active children in order, descendants at a level, and the path", async () => {
      expect((await locations.listLocations({})).items).toEqual([expect.objectContaining({ id: rootId, level: "COUNTRY" })]);
      expect((await locations.listLocations({ parentId: ids.R })).items.map((l) => l.id)).toEqual([ids.D, ids.D2]);
      expect((await locations.listLocations({ parentId: ids.C })).items.map((l) => l.id)).toEqual([ids.Q]); // QI inactive
      expect(new Set((await locations.listLocations({ parentId: ids.D, level: "CITY" })).items.map((l) => l.id))).toEqual(new Set([ids.C, ids.CD]));
      expect((await locations.getLocationPath({ id: ids.Q })).items.map((l) => l.level)).toEqual(["COUNTRY", "REGION", "DIVISION", "SUBDIVISION", "CITY", "QUARTER"]);
      expect(await codeOf(locations.getLocationPath({ id: "nope" }))).toBe(status.NOT_FOUND);
    });

    it("adds cities and quarters under the right level only; names are unique per parent ignoring case and accents", async () => {
      const q = await locations.createLocation({ parentId: ids.C, level: "QUARTER", name: `Kotto ${tag}`, nameEn: "", actorId });
      created.push(q.id);
      expect(q).toMatchObject({ parentId: ids.C, level: "QUARTER", isActive: true });
      expect(q.nameEn).toBeUndefined();
      expect(await prisma.db.ordersAuditLog.count({ where: { entityId: q.id, action: "location.create" } })).toBe(1);
      expect(await codeOf(locations.createLocation({ parentId: ids.C, level: "QUARTER", name: `KÖTTO ${tag}`, actorId }))).toBe(status.ALREADY_EXISTS);
      expect(await codeOf(locations.createLocation({ parentId: ids.D, level: "QUARTER", name: "X", actorId }))).toBe(status.INVALID_ARGUMENT);
      expect(await codeOf(locations.createLocation({ parentId: ids.Q, level: "CITY", name: "X", actorId }))).toBe(status.INVALID_ARGUMENT);
      expect(await codeOf(locations.createLocation({ parentId: ids.D, level: "REGION", name: "X", actorId }))).toBe(status.INVALID_ARGUMENT);
      const city = await locations.createLocation({ parentId: ids.D, level: "CITY", name: `Petite ${tag}`, actorId });
      created.push(city.id);
      expect(city.parentId).toBe(ids.D);
    });

    it("rename keeps typed matching in step; deactivate hides from pickers and is audited", async () => {
      const r = await locations.updateLocation({ id: ids.QI, name: `Nouveau ${tag}`, nameEn: `New ${tag}`, actorId });
      expect(r).toMatchObject({ name: `Nouveau ${tag}`, nameEn: `New ${tag}`, isActive: false });
      expect(await locations.updateLocation({ id: ids.QI, nameEn: "", actorId })).not.toHaveProperty("nameEn", expect.anything());
      await locations.updateLocation({ id: ids.QI, isActive: true, actorId });
      expect(await quote({ divisionId: ids.D, cityId: ids.C, quarterText: `nouveau ${tag}` })).toMatchObject({ feeXaf: 500, matched: { id: ids.QI } });
      await locations.updateLocation({ id: ids.QI, isActive: false, actorId });
      expect((await locations.listLocations({ parentId: ids.C })).items.map((l) => l.id)).not.toContain(ids.QI);
      const actions = (await prisma.db.ordersAuditLog.findMany({ where: { entityId: ids.QI, entity: "Location" }, orderBy: { createdAt: "asc" } })).map((a) => a.action);
      expect(actions).toEqual(["location.update", "location.update", "location.activate", "location.deactivate"]);
      expect(await codeOf(locations.updateLocation({ id: rootId, isActive: false, actorId }))).toBe(status.FAILED_PRECONDITION);
      expect(await codeOf(locations.updateLocation({ id: ids.Q, name: `bepanda LAC ${tag} `, actorId }))).not.toBe(status.ALREADY_EXISTS); // its own name
      expect(await codeOf(locations.updateLocation({ id: ids.QI, name: `Bépanda Lac ${tag}`, actorId }))).toBe(status.ALREADY_EXISTS);
    });

    it("delete: only an unused admin-level node; anything with children, a rate or addresses is deactivated instead", async () => {
      const leaf = await locations.createLocation({ parentId: ids.C2, level: "QUARTER", name: `Typo ${tag}`, actorId });
      await locations.deleteLocation({ id: leaf.id, actorId });
      expect(await prisma.db.location.count({ where: { id: leaf.id } })).toBe(0);
      expect(await prisma.db.ordersAuditLog.count({ where: { entityId: leaf.id, action: "location.delete" } })).toBe(1);
      await prisma.db.ordersAuditLog.deleteMany({ where: { entityId: leaf.id } });
      expect(await codeOf(locations.deleteLocation({ id: ids.Q, actorId }))).toBe(status.FAILED_PRECONDITION); // has a rate
      expect(await codeOf(locations.deleteLocation({ id: ids.S, actorId }))).toBe(status.FAILED_PRECONDITION); // has a city
      expect(await codeOf(locations.deleteLocation({ id: ids.D, actorId }))).toBe(status.FAILED_PRECONDITION); // official level
      expect(await codeOf(locations.deleteLocation({ id: "nope", actorId }))).toBe(status.NOT_FOUND);
    });
  });

  describe("address book: ownership and the single default", () => {
    const input = (over: Partial<order.AddressInput> = {}): order.AddressInput => ({
      userId: userA,
      recipientName: "Awa Ngono",
      recipientPhone: "6 99 88 77 66",
      regionId: ids.R,
      divisionId: ids.D,
      cityId: ids.C,
      quarterId: ids.Q,
      landmark: "Face à la pharmacie du Lac",
      isDefault: false,
      ...over,
    });
    const defaults = async (userId: string) => (await prisma.db.address.findMany({ where: { userId, isDefault: true } })).map((a) => a.id);
    let first = "";
    let second = "";

    it("create: the first address becomes the default; the sub-division is filled in from the city; phone in E.164", async () => {
      const a = await book.createAddress(input({ label: "Maison" }));
      first = a.id;
      expect(a).toMatchObject({
        label: "Maison",
        recipientPhone: "+237699887766",
        isDefault: true,
        subdivision: { id: ids.S },
        quarter: { id: ids.Q },
        landmark: "Face à la pharmacie du Lac",
      });
      const b = await book.createAddress(input({ quarterId: undefined, quarterText: "Rue sans nom", isDefault: true, cityId: ids.CD, subdivisionId: ids.S2 }));
      second = b.id;
      expect(b).toMatchObject({ isDefault: true, quarterText: "Rue sans nom", city: { id: ids.CD }, subdivision: { id: ids.S2 } });
      expect(b.quarter).toBeUndefined();
      expect(await defaults(userA)).toEqual([second]);
      expect((await book.listAddresses({ userId: userA })).items.map((x) => x.id)).toEqual([second, first]);
    });

    it("validation: landmark and recipient phone are required; the location chain must hold", async () => {
      expect(await codeOf(book.createAddress(input({ landmark: " " })))).toBe(status.INVALID_ARGUMENT);
      expect(await codeOf(book.createAddress(input({ recipientPhone: "12" })))).toBe(status.INVALID_ARGUMENT);
      expect(await codeOf(book.createAddress(input({ cityId: ids.CD })))).toBe(status.INVALID_ARGUMENT); // Q is not in CD
      expect(await codeOf(book.createAddress(input({ userId: "" })))).toBe(status.INVALID_ARGUMENT);
    });

    it("the chain is checked and errors name the field: mismatched ids, unknown ids", async () => {
      expect(await errorOf(book.createAddress(input({ cityId: ids.CD })))).toEqual({ code: status.INVALID_ARGUMENT, message: "cityId: does not match the rest of the address", details: { fields: { cityId: "PLACE_MISMATCH" } } });
      expect(await errorOf(book.createAddress(input({ regionId: ids.R, divisionId: ids.D2 })))).toMatchObject({ message: expect.stringMatching(/^divisionId: /) });
      expect(await errorOf(book.createAddress(input({ quarterId: "00000000-0000-7000-8000-000000000000" })))).toEqual({ code: status.INVALID_ARGUMENT, message: "quarterId: unknown location", details: { fields: { quarterId: "PLACE_UNKNOWN" } } });
    });

    it("a new or edited address refuses inactive places, naming the field; nothing is written", async () => {
      const count = await prisma.db.address.count({ where: { userId: userA } });
      expect(await errorOf(book.createAddress(input({ quarterId: ids.QI })))).toEqual({
        code: status.INVALID_ARGUMENT,
        message: "quarterId: this place is no longer available, pick another one",
        details: { fields: { quarterId: "PLACE_UNAVAILABLE" } },
      });
      // An inactive sub-division implied by the city, and an inactive city.
      await prisma.db.location.update({ where: { id: ids.S }, data: { isActive: false } });
      try {
        expect(await errorOf(book.createAddress(input()))).toMatchObject({ code: status.INVALID_ARGUMENT, message: expect.stringMatching(/^subdivisionId: /) });
      } finally {
        await prisma.db.location.update({ where: { id: ids.S }, data: { isActive: true } });
      }
      await prisma.db.location.update({ where: { id: ids.CD }, data: { isActive: false } });
      try {
        expect(await errorOf(book.createAddress(input({ cityId: ids.CD, quarterId: undefined, quarterText: "Rue" })))).toMatchObject({ message: expect.stringMatching(/^cityId: /) });
      } finally {
        await prisma.db.location.update({ where: { id: ids.CD }, data: { isActive: true } });
      }
      expect(await prisma.db.address.count({ where: { userId: userA } })).toBe(count);
      // Edit: same rule, the saved row is untouched.
      const before = await prisma.db.address.findUniqueOrThrow({ where: { id: first } });
      expect(await codeOf(book.updateAddress(input({ id: first, quarterId: ids.QI })))).toBe(status.INVALID_ARGUMENT);
      expect(await prisma.db.address.findUniqueOrThrow({ where: { id: first } })).toEqual(before);
      // A typed name of an inactive quarter is not matched: it stays text and the city's rate applies.
      const qi = await prisma.db.location.findUniqueOrThrow({ where: { id: ids.QI } });
      expect(qi.isActive).toBe(false);
      const typed = await book.createAddress(input({ quarterId: undefined, quarterText: qi.name }));
      expect(typed).toMatchObject({ quarterText: qi.name });
      expect(typed.quarter).toBeUndefined();
      await book.deleteAddress({ id: typed.id, userId: userA });
    });

    it("another customer cannot read, change, delete or default someone else's address (NOT_FOUND, nothing changes)", async () => {
      const before = await prisma.db.address.findUniqueOrThrow({ where: { id: first } });
      expect(await codeOf(book.getAddress({ id: first, userId: userB }))).toBe(status.NOT_FOUND);
      expect(await codeOf(book.updateAddress(input({ id: first, userId: userB, landmark: "Pirate" })))).toBe(status.NOT_FOUND);
      expect(await codeOf(book.deleteAddress({ id: first, userId: userB }))).toBe(status.NOT_FOUND);
      expect(await codeOf(book.setDefaultAddress({ id: first, userId: userB }))).toBe(status.NOT_FOUND);
      expect((await book.listAddresses({ userId: userB })).items).toEqual([]);
      expect(await prisma.db.address.findUniqueOrThrow({ where: { id: first } })).toEqual(before);
      expect(await prisma.db.address.count({ where: { userId: userB } })).toBe(0);
    });

    it("update replaces the address; a typed quarter that exists is stored as the picked node; isDefault false never unsets", async () => {
      const u = await book.updateAddress(input({ id: second, quarterId: undefined, quarterText: `bepanda lac ${tag}`, cityId: ids.C, subdivisionId: undefined, landmark: "Portail bleu" }));
      expect(u).toMatchObject({ id: second, isDefault: true, quarter: { id: ids.Q }, landmark: "Portail bleu", city: { id: ids.C }, subdivision: { id: ids.S } });
      expect(u.quarterText).toBeUndefined();
      expect((await book.getAddress({ id: second, userId: userA })).landmark).toBe("Portail bleu");
    });

    // ~14 serial transactions over the remote dev DB: 30 s is too tight on a slow Neon link.
    it("set default moves it; concurrent changes never leave two defaults; deleting the default promotes the newest", { timeout: 90_000 }, async () => {
      expect((await book.setDefaultAddress({ id: first, userId: userA })).isDefault).toBe(true);
      expect(await defaults(userA)).toEqual([first]);
      for (let round = 0; round < 3; round++) {
        const results = await Promise.allSettled([book.setDefaultAddress({ id: first, userId: userA }), book.setDefaultAddress({ id: second, userId: userA })]);
        for (const r of results) if (r.status === "rejected") expect((r.reason as RpcException).getError()).toMatchObject({ code: status.FAILED_PRECONDITION });
        expect(await defaults(userA)).toHaveLength(1);
      }
      await book.setDefaultAddress({ id: first, userId: userA });
      await book.deleteAddress({ id: first, userId: userA });
      expect(await defaults(userA)).toEqual([second]);
      expect(await codeOf(book.getAddress({ id: first, userId: userA }))).toBe(status.NOT_FOUND);
    });

    it("a node used by an address cannot be deleted", async () => {
      const city = await locations.createLocation({ parentId: ids.D2, level: "CITY", name: `Used ${tag}`, actorId });
      created.push(city.id);
      await book.createAddress(input({ userId: userB, divisionId: ids.D2, cityId: city.id, quarterId: undefined, quarterText: "Centre" }));
      expect(await codeOf(locations.deleteLocation({ id: city.id, actorId }))).toBe(status.FAILED_PRECONDITION);
    });
  });

  describe("seed: re-running corrects names instead of adding nodes again", () => {
    // Only a tagged region under the real root: seedTree touches nothing outside the tree it is given.
    const tree = (division: string, city: SeedNode): SeedNode => ({
      name: "Cameroun",
      level: "COUNTRY",
      children: [{ name: `zz Seed ${tag}`, level: "REGION", children: [{ name: division, level: "DIVISION", children: [{ name: `West Coast ${tag}`, level: "SUBDIVISION", children: [city] }] }] }],
    });
    const subtree = async () => {
      const region = await prisma.db.location.findFirstOrThrow({ where: { parentId: rootId, slug: slugify(`zz Seed ${tag}`) } });
      const division = await prisma.db.location.findFirstOrThrow({ where: { parentId: region.id } });
      const sub = await prisma.db.location.findFirstOrThrow({ where: { parentId: division.id } });
      const cities = await prisma.db.location.findMany({ where: { parentId: sub.id } });
      return { region, division, sub, cities };
    };

    it("same slug: the name is corrected in place; formerly: the old node is renamed; a third run changes nothing", async () => {
      const first = await seedTree(prisma.db, tree(`Nyong-et-Kéllé ${tag}`, { name: `West Coast ${tag}`, level: "CITY" }));
      const v1 = await subtree();
      created.push(v1.region.id, v1.division.id, v1.sub.id, ...v1.cities.map((c) => c.id));
      expect(first).toMatchObject({ created: 4, renamed: [] });

      const fixed = tree(`Nyong-et-Kellé ${tag}`, { name: `Idenau ${tag}`, formerly: `West Coast ${tag}`, level: "CITY" });
      expect(await seedTree(prisma.db, fixed)).toMatchObject({ created: 0, renamed: [expect.stringContaining("Kellé"), expect.stringContaining("Idenau")] });
      const v2 = await subtree();
      expect(v2.division).toMatchObject({ id: v1.division.id, name: `Nyong-et-Kellé ${tag}` });
      expect(v2.cities).toEqual([expect.objectContaining({ id: v1.cities[0].id, name: `Idenau ${tag}`, slug: slugify(`Idenau ${tag}`) })]);

      expect(await seedTree(prisma.db, fixed)).toMatchObject({ created: 0, renamed: [] });
      expect((await subtree()).cities).toHaveLength(1);
    });
  });
});

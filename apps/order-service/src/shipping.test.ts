// The shipping rule (G11) without a database: every combination of tiers, rates and active flags.
import { status } from "@grpc/grpc-js";
import { RpcException } from "@nestjs/microservices";
import type { Location as DbLocation, ShippingRate as DbRate } from "@repo/database";
import { describe, expect, it } from "vitest";
import { type ChainLink, firstRate, quoteOf, shippingTree } from "./shipping";

const TIERS = ["QUARTER", "CITY", "SUBDIVISION", "DIVISION", "REGION", "COUNTRY"] as const;
const at = new Date("2026-11-16T00:00:00Z");
const node = (id: string, level: string, parentId: string | null = null, over: Partial<DbLocation> = {}): DbLocation =>
  ({ id, name: id, nameEn: null, slug: id, level, parentId, isActive: true, sortOrder: 0, createdAt: at, updatedAt: at, ...over }) as DbLocation;
const rate = (locationId: string, feeXaf: number, over: Partial<DbRate> = {}): DbRate =>
  ({ id: `r-${locationId}`, locationId, feeXaf, etaMinDays: 1, etaMaxDays: 2, isActive: true, updatedBy: null, updatedAt: at, ...over }) as DbRate;

// Per tier: 0 no rate · 1 active rate on an active node · 2 inactive rate · 3 active rate on an inactive node.
type State = 0 | 1 | 2 | 3;
const chainOf = (states: State[]): ChainLink[] =>
  TIERS.map((level, i) => ({
    node: node(level, level, null, { isActive: states[i] !== 3 }),
    rate: states[i] === 0 ? undefined : rate(level, 1000 * (i + 1), { isActive: states[i] !== 2 }),
  }));

describe("firstRate: quarter -> city -> sub-division -> division -> region -> country", () => {
  it("every one of the 4^6 tier states: the most specific active rate on an active node wins, else nothing", () => {
    let checked = 0;
    for (let n = 0; n < 4 ** TIERS.length; n++) {
      const states = TIERS.map((_, i) => (Math.floor(n / 4 ** i) % 4) as State);
      const expected = states.indexOf(1);
      const hit = firstRate(chainOf(states));
      expect(hit?.node.level, states.join("")).toBe(expected === -1 ? undefined : TIERS[expected]);
      checked++;
    }
    expect(checked).toBe(4096);
  });

  it("every present/missing combination of tiers (2^6): the first present tier matches, the fee is its own", () => {
    for (let mask = 1; mask < 2 ** TIERS.length; mask++) {
      const states = TIERS.map((_, i) => ((mask >> i) & 1) as State);
      const first = states.indexOf(1);
      expect(quoteOf(chainOf(states))).toMatchObject({ feeXaf: 1000 * (first + 1), matched: { level: TIERS[first] } });
    }
  });

  it("no rate anywhere (no national default) is FAILED_PRECONDITION, never a free delivery", () => {
    const e = (() => {
      try {
        quoteOf(chainOf([0, 2, 3, 0, 2, 3]));
      } catch (err) {
        return err;
      }
    })();
    expect(e).toBeInstanceOf(RpcException);
    expect((e as RpcException).getError()).toMatchObject({ code: status.FAILED_PRECONDITION });
  });

  it("the Phase 4 Exit: Bonamoussadi 1 000, elsewhere in Douala 1 500, elsewhere 3 000, with their ETAs", () => {
    const country = { node: node("cm", "COUNTRY"), rate: rate("cm", 3000, { etaMinDays: 3, etaMaxDays: 7 }) };
    const douala = { node: node("douala", "CITY"), rate: rate("douala", 1500) };
    const bonamoussadi = { node: node("bonamoussadi", "QUARTER"), rate: rate("bonamoussadi", 1000) };
    const plain = (id: string, level: string) => ({ node: node(id, level) });
    const wouri = [plain("wouri", "DIVISION"), plain("littoral", "REGION"), country];
    expect(quoteOf([bonamoussadi, douala, ...wouri])).toMatchObject({ feeXaf: 1000, etaMinDays: 1, etaMaxDays: 2, matched: { id: "bonamoussadi" } });
    expect(quoteOf([plain("akwa", "QUARTER"), douala, ...wouri])).toMatchObject({ feeXaf: 1500, etaMinDays: 1, etaMaxDays: 2, matched: { id: "douala" } });
    expect(quoteOf([plain("dschang", "CITY"), plain("dschang-sub", "SUBDIVISION"), plain("menoua", "DIVISION"), plain("ouest", "REGION"), country])).toMatchObject({
      feeXaf: 3000,
      etaMinDays: 3,
      etaMaxDays: 7,
      matched: { id: "cm", level: "COUNTRY" },
    });
  });
});

describe("shippingTree: own and effective rate per node", () => {
  //  cm (3000) > ouest (no rate) > menoua (2000, node inactive) > dschang (no rate) > foto (1000), keleng (rate off)
  //            > littoral (2500) > wouri > douala (1500)
  const nodes = [
    node("dschang", "CITY", "menoua"),
    node("cm", "COUNTRY"),
    node("menoua", "DIVISION", "ouest", { isActive: false }),
    node("ouest", "REGION", "cm", { name: "Ouest" }),
    node("littoral", "REGION", "cm", { name: "Littoral" }),
    node("foto", "QUARTER", "dschang", { sortOrder: 2 }),
    node("keleng", "QUARTER", "dschang", { sortOrder: 1 }),
    node("wouri", "DIVISION", "littoral"),
    node("douala", "CITY", "wouri"),
  ];
  const rates = [rate("cm", 3000), rate("menoua", 2000), rate("foto", 1000), rate("keleng", 800, { isActive: false }), rate("littoral", 2500), rate("douala", 1500)];
  const tree = shippingTree(nodes, rates);
  const byId = Object.fromEntries(tree.map((t) => [t.location!.id, t]));

  it("parents before children, siblings by sortOrder then name", () => {
    expect(tree.map((t) => t.location!.id)).toEqual(["cm", "littoral", "wouri", "douala", "ouest", "menoua", "dschang", "keleng", "foto"]);
  });

  it("own rate as stored; effective = own when active on an active node, else the nearest such ancestor", () => {
    expect(byId.cm.effective).toMatchObject({ feeXaf: 3000, locationId: "cm", inherited: false });
    expect(byId.ouest.rate).toBeUndefined();
    expect(byId.ouest.effective).toMatchObject({ feeXaf: 3000, locationId: "cm", level: "COUNTRY", inherited: true });
    expect(byId.menoua.rate).toMatchObject({ feeXaf: 2000, isActive: true }); // shown, but the node is inactive...
    expect(byId.menoua.effective).toMatchObject({ feeXaf: 3000, locationId: "cm", inherited: true }); // ...so it does not apply
    expect(byId.dschang.effective).toMatchObject({ feeXaf: 3000, locationId: "cm", inherited: true });
    expect(byId.foto.effective).toMatchObject({ feeXaf: 1000, locationId: "foto", inherited: false });
    expect(byId.keleng.rate).toMatchObject({ feeXaf: 800, isActive: false });
    expect(byId.keleng.effective).toMatchObject({ feeXaf: 3000, inherited: true });
    expect(byId.wouri.effective).toMatchObject({ feeXaf: 2500, locationId: "littoral", name: "Littoral", inherited: true });
    expect(byId.douala.effective).toMatchObject({ feeXaf: 1500, inherited: false });
  });

  it("agrees with the quote walk for every node", () => {
    const nodeOf = new Map(nodes.map((n) => [n.id, n]));
    const rateOf = new Map(rates.map((r) => [r.locationId, r]));
    for (const n of nodes) {
      const chain: ChainLink[] = [];
      for (let cur: DbLocation | undefined = n; cur; cur = cur.parentId ? nodeOf.get(cur.parentId) : undefined) chain.push({ node: cur, rate: rateOf.get(cur.id) });
      expect(byId[n.id].effective?.locationId, n.id).toBe(firstRate(chain)?.node.id);
    }
  });

  it("without a national default, nodes with no rate above them have no effective rate", () => {
    const t = shippingTree([node("cm", "COUNTRY"), node("x", "REGION", "cm")], [rate("x", 900)]);
    expect(t.map((n) => n.effective?.feeXaf)).toEqual([undefined, 900]);
  });
});

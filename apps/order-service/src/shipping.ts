import { Controller } from "@nestjs/common";
import { GrpcMethod } from "@nestjs/microservices";
import { status } from "@grpc/grpc-js";
import { bulkShippingRateSchema, LOCATION_LEVELS, shippingQuoteSchema, upsertShippingRateSchema, type z } from "@repo/contracts";
import type { Location as DbLocation, ShippingRate as DbRate } from "@repo/database";
import { order } from "@repo/proto";
import { PrismaService } from "@repo/service-kit";
import { descendantIds, parse, pathOf, requireField, rpcError, slugify, toLocation, toRate, type Tx, bySortThenName, writeAudit } from "./common";

type Active = { isActive: boolean };
export type ChainLink<N extends Active = DbLocation, R extends Active = DbRate> = { node: N; rate?: R | null };

/**
 * THE shipping rule (G11): most specific first, the first node that is active AND has an active rate wins.
 * The COUNTRY node at the end carries the national default. undefined = no rate anywhere (no national default).
 */
export const firstRate = <N extends Active, R extends Active>(chain: readonly ChainLink<N, R>[]) => chain.find((c) => c.node.isActive && c.rate?.isActive);

/**
 * The admin shipping tree: every node with its own rate and its effective one (the rate a quote to it would use,
 * by the same rule as firstRate over its path). Parents before children, siblings in display order. O(n), no queries.
 */
export function shippingTree(nodes: DbLocation[], rates: DbRate[]): order.ShippingTreeNode[] {
  const rateOf = new Map(rates.map((r) => [r.locationId, r]));
  const children = new Map<string | null, DbLocation[]>();
  for (const n of nodes) children.set(n.parentId, [...(children.get(n.parentId) ?? []), n]);
  const out: order.ShippingTreeNode[] = [];
  const visit = (n: DbLocation, inherited: ChainLink | undefined) => {
    const own = rateOf.get(n.id);
    const eff = firstRate([{ node: n, rate: own }]) ?? inherited;
    out.push({
      location: toLocation(n),
      rate: own && toRate(own),
      effective: eff && {
        feeXaf: eff.rate!.feeXaf,
        etaMinDays: eff.rate!.etaMinDays,
        etaMaxDays: eff.rate!.etaMaxDays,
        locationId: eff.node.id,
        level: eff.node.level,
        name: eff.node.name,
        inherited: eff.node.id !== n.id,
      },
    });
    for (const c of (children.get(n.id) ?? []).sort(bySortThenName)) visit(c, eff);
  };
  for (const root of (children.get(null) ?? []).sort(bySortThenName)) visit(root, undefined);
  return out;
}

/** Address location ids normalised against the tree (sub-division filled in from the city, typed quarter matched). */
export interface ResolvedLocation {
  regionId: string;
  divisionId?: string;
  subdivisionId?: string;
  cityId?: string;
  quarterId?: string;
  quarterText?: string;
  /** Most specific first: quarter (picked or matched), city, sub-division, division, region, country. */
  chain: ChainLink[];
}

const FIELDS = [
  ["regionId", "REGION"],
  ["divisionId", "DIVISION"],
  ["subdivisionId", "SUBDIVISION"],
  ["cityId", "CITY"],
  ["quarterId", "QUARTER"],
] as const;

/**
 * Checks an address against the tree and returns the walk quarter -> city -> sub-division -> division -> region -> country.
 * The deepest id decides the path; every other id must lie on it (a cheap quarter cannot be glued onto another city).
 * A city that sits directly under its division (Douala) may carry a sibling sub-division (Douala Ve) for the rider; it is
 * kept but not walked. A typed quarter is matched on the city's active quarters ignoring case and accents, else the city's
 * rate applies. Inactive nodes stay valid on an address; firstRate skips their rates.
 */
export async function resolveLocation(db: Tx, input: z.output<typeof shippingQuoteSchema>): Promise<ResolvedLocation> {
  // Errors name the field first ("cityId: ..."), like parse(), so a form can put the message on the right select.
  const deepest = ([...FIELDS].reverse().find(([field]) => input[field]) ?? FIELDS[0])[0];
  const path = await pathOf(db, input[deepest]!);
  const mismatch = (field: string) => rpcError(status.INVALID_ARGUMENT, `${field}: does not match the rest of the address`, { fields: { [field]: "PLACE_MISMATCH" } });
  if (!path.length || path[0].level !== "COUNTRY") throw rpcError(status.INVALID_ARGUMENT, `${deepest}: unknown location`, { fields: { [deepest]: "PLACE_UNKNOWN" } });
  const { regionId, divisionId, subdivisionId, cityId, quarterId, quarterText } = input;
  const resolved: Omit<ResolvedLocation, "chain"> = { regionId, divisionId, subdivisionId, cityId, quarterId, quarterText };
  const onPath = (level: string) => path.find((n) => n.level === level);

  for (const [field, level] of FIELDS) {
    const id = input[field];
    if (!id || path.some((n) => n.id === id && n.level === level)) continue;
    // The one id allowed off the path: a sub-division next to a city that hangs directly under the division.
    const informational =
      field === "subdivisionId" &&
      !onPath("SUBDIVISION") &&
      onPath("CITY") &&
      (await db.location.count({ where: { id, level: "SUBDIVISION", parentId: onPath("DIVISION")!.id } }));
    if (!informational) throw mismatch(field);
  }
  // Ids the caller left out are implied by the path (picking a city implies its sub-division).
  for (const [field, level] of FIELDS) if (!resolved[field] && onPath(level)) resolved[field] = onPath(level)!.id;

  let quarter: DbLocation | null = null;
  if (resolved.quarterId) resolved.quarterText = undefined;
  else if (input.quarterText && resolved.cityId) {
    quarter = await db.location.findFirst({ where: { parentId: resolved.cityId, level: "QUARTER", slug: slugify(input.quarterText), isActive: true } });
    if (quarter) [resolved.quarterId, resolved.quarterText] = [quarter.id, undefined];
  }
  const nodes = quarter ? [quarter, ...path.reverse()] : path.reverse();
  const rates = await db.shippingRate.findMany({ where: { locationId: { in: nodes.map((n) => n.id) } } });
  const rateOf = new Map(rates.map((r) => [r.locationId, r]));
  return { ...resolved, chain: nodes.map((node) => ({ node, rate: rateOf.get(node.id) })) };
}

/** Fee + ETA for an address (F08). Phase 5 checkout calls this with the address it snapshots. */
export function quoteOf(chain: ChainLink[]): order.ShippingQuote {
  const hit = firstRate(chain);
  if (!hit) throw rpcError(status.FAILED_PRECONDITION, "No shipping rate applies here: set the national default rate");
  return { feeXaf: hit.rate!.feeXaf, etaMinDays: hit.rate!.etaMinDays, etaMaxDays: hit.rate!.etaMaxDays, matched: toLocation(hit.node) };
}

const rank = (level: string) => LOCATION_LEVELS.indexOf(level as (typeof LOCATION_LEVELS)[number]);

// Callers (the gateway) check the ADMIN role; every rate change is audited in its own transaction (F24).
@Controller()
export class ShippingController
  implements Pick<order.OrderServiceController, "upsertShippingRate" | "deleteShippingRate" | "setRateForChildren" | "listShippingTree" | "getShippingQuote">
{
  constructor(private readonly prisma: PrismaService) {}

  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async getShippingQuote(req: order.AddressLocation): Promise<order.ShippingQuote> {
    const input = parse(shippingQuoteSchema, req);
    return quoteOf((await resolveLocation(this.prisma.db, input)).chain);
  }

  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async listShippingTree(): Promise<order.ShippingTree> {
    const [nodes, rates] = await Promise.all([this.prisma.db.location.findMany(), this.prisma.db.shippingRate.findMany()]);
    return { nodes: shippingTree(nodes, rates) };
  }

  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async upsertShippingRate(req: order.UpsertShippingRateRequest): Promise<order.ShippingRate> {
    requireField(req.actorId, "actorId");
    const { locationId, ...rate } = parse(upsertShippingRateSchema, { ...req, actorId: undefined });
    return toRate(
      await this.prisma.db.$transaction(async (tx) => {
        const location = await tx.location.findUnique({ where: { id: locationId }, include: { shippingRate: true } });
        if (!location) throw rpcError(status.NOT_FOUND, "Unknown location");
        if (location.level === "COUNTRY" && !rate.isActive) throw rpcError(status.FAILED_PRECONDITION, "The national default rate cannot be turned off");
        const data = { ...rate, updatedBy: req.actorId };
        const after = await tx.shippingRate.upsert({ where: { locationId }, create: { locationId, ...data }, update: data });
        await writeAudit(tx, { actorId: req.actorId, action: "shipping_rate.upsert", entity: "ShippingRate", entityId: locationId, before: location.shippingRate, after });
        return after;
      }),
    );
  }

  /** The node falls back to its nearest ancestor's rate. The national default cannot be removed (G11). */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async deleteShippingRate(req: order.DeleteShippingRateRequest): Promise<order.Empty> {
    requireField(req.actorId, "actorId");
    await this.prisma.db.$transaction(async (tx) => {
      const before = await tx.shippingRate.findUnique({ where: { locationId: req.locationId }, include: { location: true } });
      if (!before) throw rpcError(status.NOT_FOUND, "This location has no rate of its own");
      if (before.location.level === "COUNTRY") throw rpcError(status.FAILED_PRECONDITION, "The national default rate cannot be removed");
      await tx.shippingRate.delete({ where: { locationId: req.locationId } });
      await writeAudit(tx, { actorId: req.actorId, action: "shipping_rate.delete", entity: "ShippingRate", entityId: req.locationId, before: { ...before, location: undefined } });
    });
    return {};
  }

  /** "Set for all cities in this division": every descendant at `level`, one transaction, one audit row for the batch. */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async setRateForChildren(req: order.SetRateForChildrenRequest): Promise<order.SetRateForChildrenResult> {
    requireField(req.actorId, "actorId");
    const { parentId, level, ...rate } = parse(bulkShippingRateSchema, { ...req, actorId: undefined });
    return this.prisma.db.$transaction(async (tx) => {
      const parent = await tx.location.findUnique({ where: { id: parentId } });
      if (!parent) throw rpcError(status.NOT_FOUND, "Unknown location");
      if (rank(level) <= rank(parent.level)) throw rpcError(status.INVALID_ARGUMENT, `A ${parent.level} has no ${level} below it`);
      const ids = await descendantIds(tx, parentId, level, false);
      if (!ids.length) return { count: 0 };
      const before = await tx.shippingRate.findMany({ where: { locationId: { in: ids } } });
      const data = { ...rate, isActive: true, updatedBy: req.actorId };
      await tx.shippingRate.updateMany({ where: { locationId: { in: ids } }, data });
      const existing = new Set(before.map((r) => r.locationId));
      await tx.shippingRate.createMany({ data: ids.filter((id) => !existing.has(id)).map((locationId) => ({ locationId, ...data })) });
      await writeAudit(tx, {
        actorId: req.actorId,
        action: "shipping_rate.bulk_set",
        entity: "Location",
        entityId: parentId,
        before: { replaced: before },
        after: { level, ...rate, count: ids.length },
      });
      return { count: ids.length };
    });
  }
}

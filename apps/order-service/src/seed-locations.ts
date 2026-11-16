// pnpm --filter order-service seed:locations
// Loads the Cameroon tree (src/data/cameroon-locations.json, source noted in the file) and the Phase 4 Exit rates.
// Idempotent: adds what is missing (matched by parent + slug), never renames, moves or deletes, never overwrites a rate.
import type { LocationLevel } from "@repo/contracts";
import { createPrismaClient, type PrismaClient } from "@repo/database";
import { slugify } from "./common";
import data from "./data/cameroon-locations.json";

export interface SeedNode {
  name: string;
  nameEn?: string;
  level: LocationLevel;
  children?: SeedNode[];
}

/** Phase 4 Exit: national default 3 000, Douala 1 500, Bonamoussadi 1 000 FCFA. Path = names below the root. */
export const EXIT_RATES = [
  { path: [], feeXaf: 3000, etaMinDays: 3, etaMaxDays: 7 },
  { path: ["Littoral", "Wouri", "Douala"], feeXaf: 1500, etaMinDays: 1, etaMaxDays: 2 },
  { path: ["Littoral", "Wouri", "Douala", "Bonamoussadi"], feeXaf: 1000, etaMinDays: 1, etaMaxDays: 2 },
];

/** Breadth first, one round trip per level: siblings that already exist (same slug) are kept as they are. */
export async function seedTree(db: PrismaClient, root: SeedNode) {
  let rootRow = await db.location.findFirst({ where: { parentId: null, level: "COUNTRY" } });
  rootRow ??= await db.location.create({ data: { name: root.name, nameEn: root.nameEn, level: root.level, slug: slugify(root.name) } });
  let layer = (root.children ?? []).map((spec) => ({ parentId: rootRow.id, spec }));
  let created = 0;
  while (layer.length) {
    const key = (parentId: string, slug: string) => `${parentId}/${slug}`;
    const seen = new Set<string>();
    for (const { parentId, spec } of layer) {
      const k = key(parentId, slugify(spec.name));
      if (seen.has(k)) throw new Error(`Duplicate sibling in the data file: ${spec.name}`);
      seen.add(k);
    }
    const parentIds = [...new Set(layer.map((l) => l.parentId))];
    const existing = new Set((await db.location.findMany({ where: { parentId: { in: parentIds } } })).map((l) => key(l.parentId!, l.slug)));
    const missing = layer.filter(({ parentId, spec }) => !existing.has(key(parentId, slugify(spec.name))));
    const r = await db.location.createMany({
      data: missing.map(({ parentId, spec }) => ({ parentId, name: spec.name, nameEn: spec.nameEn, level: spec.level, slug: slugify(spec.name) })),
    });
    created += r.count;
    const ids = new Map((await db.location.findMany({ where: { parentId: { in: parentIds } } })).map((l) => [key(l.parentId!, l.slug), l.id]));
    layer = layer.flatMap(({ parentId, spec }) => (spec.children ?? []).map((c) => ({ parentId: ids.get(key(parentId, slugify(spec.name)))!, spec: c })));
  }
  return { rootId: rootRow.id, created };
}

/** Adds each Exit rate whose location has no rate yet. */
export async function seedExitRates(db: PrismaClient, rootId: string) {
  let added = 0;
  for (const { path, ...rate } of EXIT_RATES) {
    let id = rootId;
    for (const name of path) {
      const next = await db.location.findFirst({ where: { parentId: id, slug: slugify(name) } });
      if (!next) throw new Error(`Exit rate location not found: ${path.join(" > ")}`);
      id = next.id;
    }
    added += (await db.shippingRate.createMany({ data: [{ locationId: id, ...rate }], skipDuplicates: true })).count;
  }
  return added;
}

async function main() {
  try {
    process.loadEnvFile("../../.env");
  } catch {
    // env injected
  }
  const db = createPrismaClient();
  try {
    const { rootId, created } = await seedTree(db, data.tree as SeedNode);
    const rates = await seedExitRates(db, rootId);
    const counts = await db.location.groupBy({ by: ["level"], _count: true });
    console.log(`locations: ${created} added; rates: ${rates} added`);
    console.log(Object.fromEntries(counts.map((c) => [c.level, c._count])));
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module) void main();

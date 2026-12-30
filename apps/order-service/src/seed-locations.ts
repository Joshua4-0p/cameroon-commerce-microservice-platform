// pnpm --filter order-service seed:locations
// Loads the Cameroon tree (src/data/cameroon-locations.json, source noted in the file) and the Phase 4 Exit rates
// (NODE_ENV=production: the national default rate only).
// Idempotent: a node is matched by parent + slug of its name (or of its `formerly` name); a matched node whose name differs
// from the file is renamed (the file corrects names), a missing one is added. Never moves or deletes, never overwrites a rate.
// An admin rename is reverted by a re-run when the slug stays the same; with a new slug the file's node is added back.
import type { LocationLevel } from "@repo/contracts";
import { createPrismaClient, type PrismaClient } from "@repo/database";
import { slugify } from "./common";
import data from "./data/cameroon-locations.json";

export interface SeedNode {
  name: string;
  nameEn?: string;
  /** A name this node was seeded with before: a re-run renames that node instead of adding a second one. */
  formerly?: string;
  level: LocationLevel;
  children?: SeedNode[];
}

/** Phase 4 Exit: national default 3 000, Douala 1 500, Bonamoussadi 1 000 FCFA. Path = names below the root. */
export const EXIT_RATES = [
  { path: [], feeXaf: 3000, etaMinDays: 3, etaMaxDays: 7 },
  { path: ["Littoral", "Wouri", "Douala"], feeXaf: 1500, etaMinDays: 1, etaMaxDays: 2 },
  { path: ["Littoral", "Wouri", "Douala", "Bonamoussadi"], feeXaf: 1000, etaMinDays: 1, etaMaxDays: 2 },
];

/** Breadth first, a few round trips per level (plus one per renamed node). */
export async function seedTree(db: PrismaClient, root: SeedNode) {
  let rootRow = await db.location.findFirst({ where: { parentId: null, level: "COUNTRY" } });
  rootRow ??= await db.location.create({ data: { name: root.name, nameEn: root.nameEn, level: root.level, slug: slugify(root.name) } });
  let layer = (root.children ?? []).map((spec) => ({ parentId: rootRow.id, spec }));
  let created = 0;
  const renamed: string[] = [];
  while (layer.length) {
    const key = (parentId: string, slug: string) => `${parentId}/${slug}`;
    const seen = new Set<string>();
    for (const { parentId, spec } of layer) {
      const k = key(parentId, slugify(spec.name));
      if (seen.has(k)) throw new Error(`Duplicate sibling in the data file: ${spec.name}`);
      seen.add(k);
    }
    const parentIds = [...new Set(layer.map((l) => l.parentId))];
    const existing = new Map((await db.location.findMany({ where: { parentId: { in: parentIds } } })).map((l) => [key(l.parentId!, l.slug), l]));
    const missing: typeof layer = [];
    for (const item of layer) {
      const { parentId, spec } = item;
      const row = existing.get(key(parentId, slugify(spec.name))) ?? (spec.formerly ? existing.get(key(parentId, slugify(spec.formerly))) : undefined);
      if (!row) missing.push(item);
      else if (row.name !== spec.name || (spec.nameEn !== undefined && row.nameEn !== spec.nameEn)) {
        await db.location.update({ where: { id: row.id }, data: { name: spec.name, slug: slugify(spec.name), ...(spec.nameEn !== undefined && { nameEn: spec.nameEn }) } });
        renamed.push(`${row.name} -> ${spec.name}`);
      }
    }
    const r = await db.location.createMany({
      data: missing.map(({ parentId, spec }) => ({ parentId, name: spec.name, nameEn: spec.nameEn, level: spec.level, slug: slugify(spec.name) })),
    });
    created += r.count;
    const ids = new Map((await db.location.findMany({ where: { parentId: { in: parentIds } } })).map((l) => [key(l.parentId!, l.slug), l.id]));
    layer = layer.flatMap(({ parentId, spec }) => (spec.children ?? []).map((c) => ({ parentId: ids.get(key(parentId, slugify(spec.name)))!, spec: c })));
  }
  return { rootId: rootRow.id, created, renamed };
}

/** Adds each Exit rate whose location has no rate yet. */
/** Production gets the national default only: the Douala and Bonamoussadi figures are Phase 4 demo values (C-M8). */
export const seedRates = (nodeEnv = process.env.NODE_ENV) => (nodeEnv === "production" ? EXIT_RATES.filter((r) => !r.path.length) : EXIT_RATES);

export async function seedExitRates(db: PrismaClient, rootId: string, rates = seedRates()) {
  let added = 0;
  for (const { path, ...rate } of rates) {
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
    const { rootId, created, renamed } = await seedTree(db, data.tree as SeedNode);
    const rates = await seedExitRates(db, rootId);
    const counts = await db.location.groupBy({ by: ["level"], _count: true });
    console.log(`locations: ${created} added, ${renamed.length} renamed${renamed.length ? ` (${renamed.join(", ")})` : ""}; rates: ${rates} added`);
    console.log(Object.fromEntries(counts.map((c) => [c.level, c._count])));
  } finally {
    await db.$disconnect();
  }
}

if (require.main === module) void main();

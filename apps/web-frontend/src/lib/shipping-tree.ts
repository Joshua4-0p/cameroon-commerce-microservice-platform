// Admin shipping manager logic (pure, client-safe).
import type { LocationNode, ShippingTreeNodeView } from "@repo/contracts";
import type { LocationLevel } from "@repo/contracts/constants";
import { byDisplayName, locName, normName } from "./locations";

export interface TreeNode {
  view: ShippingTreeNodeView;
  children: TreeNode[];
  parent?: TreeNode;
}

/** The flat API list (parents first) as a tree; siblings sorted by their name in the page's language. */
export function buildShippingTree(nodes: readonly ShippingTreeNodeView[], locale: string) {
  const byId = new Map<string, TreeNode>(nodes.map((view) => [view.location.id, { view, children: [] }]));
  const roots: TreeNode[] = [];
  for (const n of byId.values()) {
    const parent = n.view.location.parentId ? byId.get(n.view.location.parentId) : undefined;
    if (parent) {
      n.parent = parent;
      parent.children.push(n);
    } else roots.push(n);
  }
  const order = byDisplayName(locale);
  for (const n of byId.values()) n.children.sort((a, b) => order(a.view.location, b.view.location));
  return { roots, byId };
}

export interface Rate {
  fee: number;
  min: number;
  max: number;
}
export type RateDisplay =
  | ({ kind: "own" } & Rate)
  | ({ kind: "inherited"; from: Pick<LocationNode, "name" | "nameEn"> } & Rate)
  | { kind: "none" };

/**
 * What a node's row says: its own rate ("set here"), the rate it inherits ("Inherited from Cameroun: 3 000 FCFA,
 * 3–7 days") or no rate at all. `ignored` = the node has its own rate but it does not apply, because the location
 * or the rate is switched off; the row shows it next to the inherited one.
 */
export function rateDisplay(view: ShippingTreeNodeView, byId?: ReadonlyMap<string, TreeNode>): { shown: RateDisplay; ignored?: "locationOff" | "rateOff" } {
  const e = view.effective;
  let shown: RateDisplay = { kind: "none" };
  if (e) {
    const rate = { fee: e.feeXaf, min: e.etaMinDays, max: e.etaMaxDays };
    shown =
      e.inherited || e.locationId !== view.location.id
        ? { kind: "inherited", from: byId?.get(e.locationId)?.view.location ?? { name: e.name }, ...rate }
        : { kind: "own", ...rate };
  }
  const own = view.rate;
  const ignored = own && shown.kind !== "own" ? (!view.location.isActive ? "locationOff" : !own.isActive ? "rateOff" : undefined) : undefined;
  return { shown, ...(ignored && { ignored }) };
}

/** The rate a node would fall back to without its own rate: its parent's effective rate. */
export const fallbackOf = (n: TreeNode) => n.parent?.view.effective;

/** Descendants at a level ("all cities in this division" counts cities under sub-divisions too). */
export const countAt = (n: TreeNode, level: LocationLevel): number =>
  n.children.reduce((sum, c) => sum + (c.view.location.level === level ? 1 : 0) + countAt(c, level), 0);

/**
 * Name search (French or English name, accents ignored). `visible` = the matches and their ancestors; `open` = the
 * ancestors, expanded so every match shows in place. null = no search.
 */
export function searchTree(byId: ReadonlyMap<string, TreeNode>, query: string) {
  const q = normName(query);
  if (!q) return null;
  const matches = new Set<string>();
  const open = new Set<string>();
  for (const [id, n] of byId) {
    const { name, nameEn } = n.view.location;
    if (!normName(name).includes(q) && !(nameEn && normName(nameEn).includes(q))) continue;
    matches.add(id);
    for (let p = n.parent; p && !open.has(p.view.location.id); p = p.parent) open.add(p.view.location.id);
  }
  return { matches, open, visible: new Set([...matches, ...open]) };
}

export const treeName = (n: TreeNode, locale: string) => locName(n.view.location, locale);

// ---- Inline rate editor ----

export interface RateForm {
  fee: string;
  min: string;
  max: string;
}
export type RateError = "number" | "tooBig" | "order";
export const MAX_FEE_XAF = 1_000_000;
export const MAX_ETA_DAYS = 90;

/** Same limits as upsertShippingRateSchema: whole FCFA 0–1 000 000, whole days 0–90, minimum ≤ maximum. "1 500" is accepted. */
export function parseRateForm(f: RateForm): { ok: true; value: { feeXaf: number; etaMinDays: number; etaMaxDays: number } } | { ok: false; errors: Partial<Record<keyof RateForm, RateError>> } {
  const num = (s: string) => {
    const t = s.replace(/[\s  ]/g, "");
    return /^\d+$/.test(t) ? Number(t) : NaN;
  };
  const check = (n: number, max: number): RateError | undefined => (Number.isNaN(n) ? "number" : n > max ? "tooBig" : undefined);
  const fee = num(f.fee);
  const min = num(f.min);
  const max = num(f.max);
  const errors: Partial<Record<keyof RateForm, RateError>> = {};
  const e = { fee: check(fee, MAX_FEE_XAF), min: check(min, MAX_ETA_DAYS), max: check(max, MAX_ETA_DAYS) };
  for (const k of ["fee", "min", "max"] as const) if (e[k]) errors[k] = e[k];
  if (!e.min && !e.max && min > max) errors.max = "order";
  return Object.keys(errors).length ? { ok: false, errors } : { ok: true, value: { feeXaf: fee, etaMinDays: min, etaMaxDays: max } };
}

/**
 * A sub-division next to a city that spans the division (Douala Ve beside Douala, the Yaoundé sub-divisions): the
 * quote walk reaches the city first, so a rate here would never apply, unless the sub-division has towns of its own
 * (Douala VIe → Manoka). The manager offers no rate editor on such nodes.
 */
export const rateNeverApplies = (n: TreeNode) =>
  n.view.location.level === "SUBDIVISION" &&
  !n.children.some((c) => c.view.location.level === "CITY") &&
  !!n.parent?.children.some((c) => c.view.location.level === "CITY");

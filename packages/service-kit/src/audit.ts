import { status } from "@grpc/grpc-js";
import { rpcError } from "./index";

/** The AuditLog shape every service copies (F24). */
export interface AuditRow {
  id: string;
  actorId: string;
  action: string;
  entity: string;
  entityId: string;
  before: unknown;
  after: unknown;
  createdAt: Date;
}
/** auth / product / order / chat AuditLogRequest (same fields in each proto). */
export interface AuditQuery {
  actorId?: string;
  entity?: string;
  entityId?: string;
  from?: string;
  to?: string;
  cursor?: string;
  limit: number;
}
export interface AuditEntryOut {
  id: string;
  actorId: string;
  action: string;
  entity: string;
  entityId: string;
  beforeJson?: string;
  afterJson?: string;
  createdAt: string;
}

const instant = (v: string, name: string) => {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw rpcError(status.INVALID_ARGUMENT, `${name}: not a date`);
  return d;
};

/** "<createdAt ISO>|<id>" of the last entry seen: the page continues strictly after it (newest first). */
export const auditCursor = (e: { createdAt: string; id: string }) => `${e.createdAt}|${e.id}`;

/**
 * One page of a service's audit log, newest first, keyset-paged on (createdAt, id) (indexed on createdAt). `model` is
 * the service's own AuditLog delegate (prisma.db.auditLog, catalogAuditLog, ...). The gateway merges the pages.
 */
export async function listAuditLog(model: { findMany(args: object): Promise<AuditRow[]> }, q: AuditQuery): Promise<{ items: AuditEntryOut[] }> {
  const limit = Math.min(Math.max(q.limit || 50, 1), 100);
  const and: object[] = [];
  if (q.actorId) and.push({ actorId: q.actorId });
  if (q.entity) and.push({ entity: q.entity });
  if (q.entityId) and.push({ entityId: q.entityId });
  if (q.from) and.push({ createdAt: { gte: instant(q.from, "from") } });
  if (q.to) and.push({ createdAt: { lt: instant(q.to, "to") } });
  if (q.cursor) {
    const i = q.cursor.lastIndexOf("|");
    if (i < 1) throw rpcError(status.INVALID_ARGUMENT, "cursor: invalid");
    const at = instant(q.cursor.slice(0, i), "cursor");
    const id = q.cursor.slice(i + 1);
    and.push({ OR: [{ createdAt: { lt: at } }, { createdAt: at, id: { lt: id } }] });
  }
  const rows = await model.findMany({ where: { AND: and }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: limit });
  return {
    items: rows.map((r) => ({
      id: r.id,
      actorId: r.actorId,
      action: r.action,
      entity: r.entity,
      entityId: r.entityId,
      beforeJson: r.before == null ? undefined : JSON.stringify(r.before),
      afterJson: r.after == null ? undefined : JSON.stringify(r.after),
      createdAt: r.createdAt.toISOString(),
    })),
  };
}

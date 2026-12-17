"use client";

import type { AuditPage, StaffListResponse } from "@repo/contracts";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { History } from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { FilterChip } from "@/components/admin/index-table";
import { EmptyState, PageHeader } from "@/components/admin/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { actionKey, AUDIT_ENTITIES, type AuditFilters, auditLink, auditName, auditSearch } from "@/lib/admin-orders";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/orders";

const dateInput =
  "h-9 rounded-full border border-input bg-background px-3 text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring data-[set=true]:border-black data-[set=true]:bg-muted";
const json = (v: unknown) => (v === null || v === undefined ? "—" : JSON.stringify(v, null, 2));

/**
 * Audit log (F24, ADMIN): every admin change across the services, newest first; filters actor, entity, date (+ one
 * entity's id from a link, e.g. an order page); 50 rows then "Load more" (cursor). Filters live in the URL.
 */
export function AuditLog({ initial }: { initial: AuditFilters }) {
  const t = useTranslations("adminAudit");
  const te = useTranslations("errors");
  const locale = useLocale();
  const [f, setF] = useState(initial);
  const set = (patch: Partial<AuditFilters>) => setF((old) => ({ ...old, ...patch }));
  useEffect(() => {
    const qs = auditSearch(f);
    window.history.replaceState(window.history.state, "", `/admin/audit${qs ? `?${qs}` : ""}`);
  }, [f]);

  const staff = useQuery({ queryKey: ["staff"], queryFn: () => api<StaffListResponse>("/admin/staff") });
  const list = useInfiniteQuery({
    queryKey: ["admin-audit", auditSearch(f)],
    queryFn: ({ pageParam }) => api<AuditPage>(`/admin/audit?${auditSearch(f, pageParam)}`),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (p) => p.nextCursor,
  });
  const rows = list.data?.pages.flatMap((p) => p.items) ?? [];
  const action = (a: string) => (t.has(`actions.${actionKey(a)}`) ? t(`actions.${actionKey(a)}`) : a);
  const entity = (e: string) => (t.has(`entities.${e}`) ? t(`entities.${e}`) : e);

  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      <div className="overflow-hidden rounded-lg border border-border bg-background">
        <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
          <FilterChip
            label={t("actor")}
            value={f.actorId}
            onChange={(actorId) => set({ actorId })}
            allLabel={t("anyActor")}
            options={(staff.data?.items ?? []).map((u) => ({ value: u.id, label: u.fullName }))}
          />
          <FilterChip
            label={t("entity")}
            value={f.entity}
            onChange={(e) => set({ entity: e, entityId: "" })}
            allLabel={t("anyEntity")}
            options={AUDIT_ENTITIES.map((e) => ({ value: e, label: entity(e) }))}
          />
          <label className="flex items-center gap-1.5">
            <span className="text-muted-foreground">{t("from")}</span>
            <input type="date" value={f.from} max={f.to || undefined} data-set={!!f.from} onChange={(e) => set({ from: e.target.value })} className={dateInput} />
          </label>
          <label className="flex items-center gap-1.5">
            <span className="text-muted-foreground">{t("to")}</span>
            <input type="date" value={f.to} min={f.from || undefined} data-set={!!f.to} onChange={(e) => set({ to: e.target.value })} className={dateInput} />
          </label>
          {f.entityId && (
            <button type="button" onClick={() => set({ entityId: "" })} className="h-9 rounded-full border border-black bg-muted px-3 font-medium">
              {t("oneEntity", { entity: entity(f.entity || "Order") })} <span aria-hidden>×</span>
            </button>
          )}
        </div>

        {list.isPending ? (
          <p role="status" className="p-6 text-muted-foreground">
            {t("loading")}
          </p>
        ) : list.isError ? (
          <p role="alert" className="p-6 text-danger">
            {te("generic")}
          </p>
        ) : rows.length === 0 ? (
          <EmptyState
            icon={History}
            text={t("empty")}
            action={
              auditSearch(f) && (
                <Button variant="secondary" onClick={() => setF({ actorId: "", entity: "", entityId: "", from: "", to: "" })}>
                  {t("showAll")}
                </Button>
              )
            }
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border bg-muted text-muted-foreground">
                  <tr>
                    <th className="h-10 px-4 font-medium">{t("when")}</th>
                    <th className="h-10 px-3 font-medium">{t("who")}</th>
                    <th className="h-10 px-3 font-medium">{t("what")}</th>
                    <th className="h-10 px-4 font-medium">{t("on")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((e) => {
                    const link = auditLink(e.entity, e.entityId);
                    const name = auditName(e);
                    return (
                      <tr key={`${e.source}-${e.id}`} className="border-b border-border align-top last:border-0">
                        <td className="px-4 py-3 whitespace-nowrap text-muted-foreground">{formatDateTime(e.createdAt, locale)}</td>
                        <td className="px-3 py-3">{e.actorName ?? t("unknownActor")}</td>
                        <td className="px-3 py-3">
                          <p className="font-medium">{action(e.action)}</p>
                          <details className="mt-1">
                            <summary className="cursor-pointer text-muted-foreground underline-offset-4 hover:underline">{t("details")}</summary>
                            <div className="mt-2 grid gap-2 md:grid-cols-2">
                              {(["before", "after"] as const).map((k) => (
                                <div key={k}>
                                  <p className="text-xs text-muted-foreground">{t(k)}</p>
                                  <pre className="max-h-48 overflow-auto rounded-md bg-muted p-2 text-xs break-all whitespace-pre-wrap">{json(e[k])}</pre>
                                </div>
                              ))}
                            </div>
                          </details>
                        </td>
                        <td className="px-4 py-3">
                          <Badge tone="neutral">{entity(e.entity)}</Badge>
                          {/* the readable name (book title, staff name, place…) when the change saved one; the raw id stays visible */}
                          {name &&
                            (link ? (
                              <Link href={link} className="mt-1 block font-medium underline-offset-4 hover:underline">
                                {name}
                              </Link>
                            ) : (
                              <p className="mt-1 font-medium">{name}</p>
                            ))}
                          <p className="mt-1">
                            {link && !name ? (
                              <Link href={link} className="text-xs break-all underline underline-offset-4 hover:text-brand-700">
                                {e.entityId}
                              </Link>
                            ) : (
                              <span className="text-xs break-all text-muted-foreground">{e.entityId}</span>
                            )}
                          </p>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {list.hasNextPage && (
              <div className="flex justify-center border-t border-border p-3">
                <Button variant="outline" size="sm" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
                  {list.isFetchingNextPage ? t("loading") : t("loadMore")}
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}

"use client";

import type { BulkShippingRateResponse, LocationNode, ShippingRateView, ShippingTreeResponse } from "@repo/contracts";
import type { CreatableLocationLevel } from "@repo/contracts/constants";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Ellipsis, MapPinned } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useDeferredValue, useMemo, useState } from "react";
import { Badge, ConfirmDialog } from "@/components/admin/details";
import { SearchBox } from "@/components/admin/index-table";
import { EmptyState, PageHeader } from "@/components/admin/page-header";
import { toast } from "@/components/admin/toast";
import { Field, FormError, fieldAria } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DeferredMenu } from "@/components/ui/deferred-menu";
import { Sheet, SheetContent } from "@/components/ui/lazy-sheet";
import { LoadError } from "@/components/load-error";
import { RowsPlaceholder } from "@/components/rows-placeholder";
import { ApiRequestError, api, errorKey } from "@/lib/api";
import { formatXaf } from "@/lib/format";
import { etaText, locName } from "@/lib/locations";
import {
  buildShippingTree,
  countAt,
  fallbackOf,
  parseRateForm,
  type RateError,
  type RateForm,
  rateDisplay,
  rateNeverApplies,
  searchTree,
  type TreeNode,
  treeName,
} from "@/lib/shipping-tree";
import { cn } from "@/lib/utils";

const KEY = ["admin", "shipping-tree"];
const iconBtn =
  "inline-flex size-9 shrink-0 items-center justify-center rounded-full outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring [&_svg]:size-4";

type RateValue = { feeXaf: number; etaMinDays: number; etaMaxDays: number };
type Confirm = { title: string; consequence: string; confirmLabel: string; run: () => Promise<void> };
type LocationTarget = { parent: TreeNode; level: CreatableLocationLevel } | { node: TreeNode };

/**
 * Shipping (§11.6 index shape: a searchable list of locations with row actions and one confirmed bulk action).
 * Each node shows its own rate or the one it inherits; rates are edited inline under the row.
 */
export function ShippingManager() {
  const t = useTranslations("adminShipping");
  const ts = useTranslations("shipping");
  const te = useTranslations("errors");
  const locale = useLocale();
  const qc = useQueryClient();
  const tree = useQuery({ queryKey: KEY, queryFn: () => api<ShippingTreeResponse>("/admin/shipping-tree") });
  const { roots, byId } = useMemo(() => buildShippingTree(tree.data?.nodes ?? [], locale), [tree.data, locale]);
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search);
  const found = useMemo(() => searchTree(byId, query), [byId, query]);
  // A node is open when its default (the country; the matches' ancestors while searching) is flipped by a click.
  const [toggled, setToggled] = useState<Set<string>>(new Set());
  const [editor, setEditor] = useState<{ id: string; bulk: boolean } | null>(null);
  const [target, setTarget] = useState<LocationTarget | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [confirmError, setConfirmError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [activateError, setActivateError] = useState<string>();

  const refresh = () => qc.invalidateQueries({ queryKey: KEY });
  const name = (n: TreeNode) => treeName(n, locale);
  const rateText = (r: { fee: number; min: number; max: number }) => `${formatXaf(r.fee)}, ${etaText(ts, r.min, r.max)}`;
  const fromRate = (r: RateValue) => rateText({ fee: r.feeXaf, min: r.etaMinDays, max: r.etaMaxDays });
  const openByDefault = (n: TreeNode) => (found ? found.open.has(n.view.location.id) : n.view.location.level === "COUNTRY");
  const isOpen = (n: TreeNode) => openByDefault(n) !== toggled.has(n.view.location.id);
  const setOpen = (n: TreeNode, open: boolean) =>
    setToggled((s) => {
      const next = new Set(s);
      if (open === openByDefault(n)) next.delete(n.view.location.id);
      else next.add(n.view.location.id);
      return next;
    });

  async function runConfirm() {
    if (!confirm) return;
    setPending(true);
    setConfirmError(undefined);
    try {
      await confirm.run();
      setConfirm(null);
    } catch (e) {
      setConfirmError(te(e instanceof ApiRequestError ? (e.status === 403 ? "forbidden" : "generic") : "network"));
    } finally {
      setPending(false);
    }
  }
  const ask = (c: Confirm) => {
    setConfirmError(undefined);
    setConfirm(c);
  };

  const askBulk = (n: TreeNode, value: RateValue) => {
    const count = countAt(n, "CITY");
    ask({
      title: t("bulkConfirm", { count, name: name(n), rate: fromRate(value) }),
      consequence: t("bulkConsequence"),
      confirmLabel: t("applyCities"),
      run: async () => {
        const r = await api<BulkShippingRateResponse>("/admin/shipping-rates/bulk", { method: "POST", body: { parentId: n.view.location.id, level: "CITY", ...value } });
        toast(t("bulkSaved", { count: r.count, name: name(n) }));
        setEditor(null);
        await refresh();
      },
    });
  };

  const askRemove = (n: TreeNode) => {
    const fb = fallbackOf(n);
    const from = fb && (byId.get(fb.locationId)?.view.location ?? { name: fb.name });
    ask({
      title: t("removeConfirm", { name: name(n) }),
      consequence: fb && from ? t("removeConsequence", { name: name(n), from: locName(from, locale), rate: rateText({ fee: fb.feeXaf, min: fb.etaMinDays, max: fb.etaMaxDays }) }) : t("removeConsequenceNone"),
      confirmLabel: t("removeRate"),
      run: async () => {
        await api(`/admin/shipping-rates/${n.view.location.id}`, { method: "DELETE" });
        toast(t("rateRemoved", { name: name(n) }));
        setEditor(null);
        await refresh();
      },
    });
  };

  const askDeactivate = (n: TreeNode) =>
    ask({
      title: t("deactivateConfirm", { name: name(n) }),
      consequence: t("deactivateConsequence"),
      confirmLabel: t("deactivate"),
      run: async () => {
        await api(`/admin/locations/${n.view.location.id}`, { method: "PATCH", body: { isActive: false } });
        toast(t("deactivated", { name: name(n) }));
        await refresh();
      },
    });

  async function activate(n: TreeNode) {
    setActivateError(undefined);
    try {
      await api(`/admin/locations/${n.view.location.id}`, { method: "PATCH", body: { isActive: true } });
      toast(t("activated", { name: name(n) }));
      await refresh();
    } catch (e) {
      setActivateError(t("activateFailed", { name: name(n), reason: te(errorKey(e)) }));
    }
  }

  const menu = (n: TreeNode) => {
    const loc = n.view.location;
    const nm = name(n);
    const items: { label: string; onSelect: () => void; danger?: boolean }[] = [];
    if (loc.level === "REGION" || loc.level === "DIVISION") items.push({ label: t("bulkCities", { name: nm }), onSelect: () => setEditor({ id: loc.id, bulk: true }) });
    if (loc.level === "DIVISION") items.push({ label: t("add.SUBDIVISION"), onSelect: () => setTarget({ parent: n, level: "SUBDIVISION" }) });
    if (loc.level === "DIVISION" || loc.level === "SUBDIVISION") items.push({ label: t("add.CITY"), onSelect: () => setTarget({ parent: n, level: "CITY" }) });
    if (loc.level === "CITY") items.push({ label: t("add.QUARTER"), onSelect: () => setTarget({ parent: n, level: "QUARTER" }) });
    items.push({ label: t("rename"), onSelect: () => setTarget({ node: n }) });
    if (loc.level !== "COUNTRY")
      items.push(loc.isActive ? { label: t("deactivate"), danger: true, onSelect: () => askDeactivate(n) } : { label: t("activate"), onSelect: () => void activate(n) });
    return (
      <DeferredMenu
        triggerProps={{ className: iconBtn, "aria-label": t("moreActions", { name: nm }), title: t("moreActions", { name: nm }) }}
        trigger={<Ellipsis strokeWidth={1.5} />}
        contentProps={{ sideOffset: 4, className: "z-50 min-w-56 rounded-lg border border-border bg-background p-1 text-sm shadow-lg" }}
        content={(M) =>
          items.map((i) => (
            <M.Item
              key={i.label}
              onSelect={i.onSelect}
              className={cn("cursor-pointer rounded-md px-2 py-2 outline-none data-[highlighted]:bg-muted", i.danger && "text-danger")}
            >
              {i.label}
            </M.Item>
          ))
        }
      />
    );
  };

  const row = (n: TreeNode): React.ReactNode => {
    const loc = n.view.location;
    const id = loc.id;
    const nm = name(n);
    const open = isOpen(n);
    const { shown, ignored } = rateDisplay(n.view, byId);
    const national = loc.level === "COUNTRY";
    const kids = !open
      ? []
      : found && !(found.matches.has(id) && toggled.has(id))
        ? n.children.filter((c) => found.visible.has(c.view.location.id))
        : n.children;
    const editing = editor?.id === id;
    const noRateHere = rateNeverApplies(n);
    const siblingCity = noRateHere ? n.parent?.children.find((c) => c.view.location.level === "CITY") : undefined;
    return (
      <li key={id}>
        <div className="flex min-h-12 flex-wrap items-center gap-x-2 gap-y-1 py-1.5 pr-2 pl-1 sm:pr-3">
          {n.children.length ? (
            <button type="button" className={iconBtn} aria-expanded={open} aria-label={t(open ? "collapse" : "expand", { name: nm })} onClick={() => setOpen(n, !open)}>
              <ChevronRight strokeWidth={1.5} className={cn("transition-transform", open && "rotate-90")} />
            </button>
          ) : (
            <span className="size-9 shrink-0" />
          )}
          <div className="min-w-44 flex-1">
            <p className="flex flex-wrap items-center gap-2 font-medium">
              {nm}
              {!loc.isActive && <Badge tone="neutral">{t("inactive")}</Badge>}
            </p>
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground">
              <span>{t(`level.${loc.level}`)} ·</span>
              {shown.kind === "own" && (
                <>
                  <span className="text-foreground tabular-nums">{rateText(shown)}</span>
                  <Badge tone="info">{t(national ? "nationalDefault" : "own")}</Badge>
                </>
              )}
              {shown.kind === "inherited" && <span>{t("inheritedFrom", { name: locName(shown.from, locale), rate: rateText(shown) })}</span>}
              {shown.kind === "none" && <Badge tone="danger">{t("noRate")}</Badge>}
            </p>
            {ignored && n.view.rate && (
              <p className="text-muted-foreground">{t(`ignored.${ignored}`, { rate: fromRate(n.view.rate) })}</p>
            )}
            {noRateHere && <p className="text-muted-foreground">{t("subdivisionNoRate", { city: siblingCity ? name(siblingCity) : "" })}</p>}
          </div>
          <div className="ml-auto flex items-center gap-1">
            {/* a rate set here earlier (API, before this rule) stays removable */}
            {(!noRateHere || n.view.rate) && (
              <Button
                size="sm"
                variant="outline"
                aria-expanded={editing && !editor.bulk}
                aria-label={t("editRateOf", { name: nm })}
                onClick={() => setEditor(editing && !editor.bulk ? null : { id, bulk: false })}
              >
                {t("editRate")}
              </Button>
            )}
            {menu(n)}
          </div>
        </div>
        {editing && (
          <RateEditor
            key={`${id}-${editor.bulk}`}
            node={n}
            name={nm}
            bulk={editor.bulk}
            bulkCount={editor.bulk ? countAt(n, "CITY") : 0}
            onCancel={() => setEditor(null)}
            onSaved={async () => {
              toast(t("rateSaved", { name: nm }));
              setEditor(null);
              await refresh();
            }}
            onBulk={(v) => askBulk(n, v)}
            onRemove={() => askRemove(n)}
          />
        )}
        {kids.length > 0 && <ul className="divide-y divide-border border-t border-border pl-3 sm:pl-6">{kids.map(row)}</ul>}
      </li>
    );
  };

  const visibleRoots = found ? roots.filter((r) => found.visible.has(r.view.location.id)) : roots;

  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      <div className="overflow-hidden rounded-lg border border-border bg-background">
        <div className="border-b border-border p-3">
          <SearchBox
            value={search}
            onChange={(v) => {
              setSearch(v);
              setToggled(new Set());
            }}
            label={t("search")}
            placeholder={t("searchPlaceholder")}
          />
        </div>
        {activateError && (
          <p role="alert" className="border-b border-border bg-danger/5 px-4 py-3 text-danger">
            {activateError}
          </p>
        )}
        {tree.isPending ? (
          <RowsPlaceholder label={t("loading")} />
        ) : tree.isError ? (
          <LoadError error={tree.error} onRetry={tree.refetch} />
        ) : visibleRoots.length === 0 ? (
          <EmptyState
            icon={MapPinned}
            text={found ? t("noMatch", { q: query.trim() }) : t("empty")}
            action={
              found && (
                <Button variant="secondary" onClick={() => setSearch("")}>
                  {t("clearSearch")}
                </Button>
              )
            }
          />
        ) : (
          <ul aria-label={t("treeLabel")} className="divide-y divide-border">
            {visibleRoots.map(row)}
          </ul>
        )}
      </div>

      <Sheet open={!!target} onOpenChange={(o) => !o && setTarget(null)}>
        {target && (
          <SheetContent
            side="center"
            title={"node" in target ? t("renameTitle", { name: name(target.node) }) : t(`addTitle.${target.level}`, { parent: name(target.parent) })}
            closeLabel={t("close")}
          >
            <LocationForm
              target={target}
              onSaved={async (loc, created) => {
                toast(t(created ? "locationAdded" : "locationSaved", { name: locName(loc, locale) }));
                if ("parent" in target) setOpen(target.parent, true);
                setTarget(null);
                await refresh();
              }}
            />
          </SheetContent>
        )}
      </Sheet>

      <ConfirmDialog
        open={!!confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={confirm?.title ?? ""}
        consequence={confirm?.consequence ?? ""}
        confirmLabel={confirm?.confirmLabel ?? ""}
        pending={pending}
        error={confirmError}
        onConfirm={() => void runConfirm()}
      />
    </>
  );
}

function RateEditor({
  node,
  name,
  bulk,
  bulkCount,
  onCancel,
  onSaved,
  onBulk,
  onRemove,
}: {
  node: TreeNode;
  name: string;
  bulk: boolean;
  bulkCount: number;
  onCancel: () => void;
  onSaved: () => Promise<void>;
  onBulk: (v: RateValue) => void;
  onRemove: () => void;
}) {
  const t = useTranslations("adminShipping");
  const te = useTranslations("errors");
  const { location: loc, rate, effective } = node.view;
  const national = loc.level === "COUNTRY";
  const start = rate ?? effective;
  const [form, setForm] = useState<RateForm>({
    fee: start ? String(start.feeXaf) : "",
    min: start ? String(start.etaMinDays) : "",
    max: start ? String(start.etaMaxDays) : "",
  });
  const [errors, setErrors] = useState<Partial<Record<keyof RateForm, RateError>>>({});
  const [formError, setFormError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const prefix = `rate-${loc.id}`;
  const msg = (k: keyof RateForm) => errors[k] && t(`errors.${k === "fee" ? "fee" : "eta"}.${errors[k]}`);
  const input = (k: keyof RateForm, label: string, help?: string) => (
    <Field id={`${prefix}-${k}`} label={label} help={help} error={msg(k)}>
      <Input
        {...fieldAria(`${prefix}-${k}`, msg(k), !!help)}
        inputMode="numeric"
        autoComplete="off"
        value={form[k]}
        onChange={(e) => setForm({ ...form, [k]: e.target.value })}
      />
    </Field>
  );

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    setFormError(undefined);
    const parsed = parseRateForm(form);
    if (!parsed.ok) {
      setErrors(parsed.errors);
      requestAnimationFrame(() => formEl.querySelector<HTMLElement>("[aria-invalid='true']")?.focus());
      return;
    }
    setErrors({});
    if (bulk) return onBulk(parsed.value);
    setSaving(true);
    try {
      await api<ShippingRateView>("/admin/shipping-rates", { method: "PUT", body: { locationId: loc.id, ...parsed.value } });
      await onSaved();
    } catch (err) {
      setFormError(te(err instanceof ApiRequestError ? (err.status === 400 ? "invalid" : err.status === 403 ? "forbidden" : "generic") : "network"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate aria-label={bulk ? t("bulkTitle", { name, count: bulkCount }) : t("editTitle", { name })} className="mx-2 mb-3 flex flex-col gap-4 rounded-lg border border-border bg-muted/50 p-4 sm:mx-3">
      <div>
        <p className="font-medium">{bulk ? t("bulkTitle", { name, count: bulkCount }) : t("editTitle", { name })}</p>
        <p className="text-muted-foreground">{bulk ? t("bulkHelp") : national ? t("nationalHelp") : t("editHelp")}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        {input("fee", t("fee"), t("feeHelp"))}
        {input("min", t("etaMin"))}
        {input("max", t("etaMax"), t("etaHelp"))}
      </div>
      <FormError message={formError} />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" disabled={saving}>
          {bulk ? t("applyCities") : t("saveRate")}
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={onCancel}>
          {t("cancel")}
        </Button>
        {!bulk &&
          rate &&
          (national ? (
            <>
              <Button type="button" size="sm" variant="link" disabled aria-describedby={`${prefix}-national`}>
                {t("removeRate")}
              </Button>
              <p id={`${prefix}-national`} className="basis-full text-muted-foreground">
                {t("nationalCannotRemove")}
              </p>
            </>
          ) : (
            <Button type="button" size="sm" variant="link" className="text-danger" onClick={onRemove}>
              {t("removeRate")}
            </Button>
          ))}
      </div>
    </form>
  );
}

function LocationForm({ target, onSaved }: { target: LocationTarget; onSaved: (loc: LocationNode, created: boolean) => Promise<void> }) {
  const t = useTranslations("adminShipping");
  const te = useTranslations("errors");
  const locale = useLocale();
  const node = "node" in target ? target.node.view.location : undefined;
  const parent = "parent" in target ? target.parent : target.node.parent;
  const [name, setName] = useState(node?.name ?? "");
  const [nameEn, setNameEn] = useState(node?.nameEn ?? "");
  const [nameError, setNameError] = useState<string>();
  const [formError, setFormError] = useState<string>();
  const [saving, setSaving] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setNameError(undefined);
    setFormError(undefined);
    const n = name.trim();
    const en = nameEn.trim();
    if (!n || n.length > 100) return setNameError(t("errors.name"));
    if (en.length > 100) return setFormError(t("errors.name"));
    const body = node
      ? { ...(n !== node.name && { name: n }), ...(en !== (node.nameEn ?? "") && { nameEn: en || null }) }
      : { parentId: (target as { parent: TreeNode }).parent.view.location.id, level: (target as { level: CreatableLocationLevel }).level, name: n, ...(en && { nameEn: en }) };
    if (node && !Object.keys(body).length) return onSaved(node, false);
    setSaving(true);
    try {
      const saved = await api<LocationNode>(node ? `/admin/locations/${node.id}` : "/admin/locations", { method: node ? "PATCH" : "POST", body });
      await onSaved(saved, !node);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 409) setNameError(t("errors.duplicate", { parent: parent ? treeName(parent, locale) : "" }));
      else setFormError(te(err instanceof ApiRequestError ? (err.status === 400 ? "invalid" : "generic") : "network"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4">
      <Field id="loc-name" label={t("fields.name")} help={t("fields.nameHelp")} error={nameError}>
        <Input {...fieldAria("loc-name", nameError, true)} lang="fr" maxLength={100} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field id="loc-nameEn" label={t("fields.nameEn")} help={t("fields.nameEnHelp")}>
        <Input {...fieldAria("loc-nameEn", undefined, true)} lang="en" maxLength={100} value={nameEn} onChange={(e) => setNameEn(e.target.value)} />
      </Field>
      <FormError message={formError} />
      <Button type="submit" className="self-end" disabled={saving}>
        {node ? t("saveLocation") : t(`add.${(target as { level: CreatableLocationLevel }).level}`)}
      </Button>
    </form>
  );
}

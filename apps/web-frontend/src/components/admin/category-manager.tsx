"use client";

import type { CatalogCategory } from "@repo/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, ChevronRight, FolderTree, ImageIcon } from "lucide-react";
import Image from "next/image";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { ConfirmDialog } from "@/components/admin/details";
import { ImageUpload } from "@/components/admin/image-upload";
import { EmptyState, PageHeader } from "@/components/admin/page-header";
import { toast } from "@/components/admin/toast";
import { Field, FormError, fieldAria } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent } from "@/components/ui/lazy-sheet";
import { LoadError } from "@/components/load-error";
import { RowsPlaceholder } from "@/components/rows-placeholder";
import { ApiRequestError, api, errorKey } from "@/lib/api";
import { preloadSchemas } from "@/lib/lazy-schema";
import { revalidateCatalog } from "@/lib/catalog-actions";
import { buildTree, CATEGORIES_KEY, type CategoryNode, categoryName, nextSortOrder, reorder, useCategories } from "@/lib/category-tree";
import { cn } from "@/lib/utils";

const iconBtn =
  "inline-flex size-9 items-center justify-center rounded-full outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring disabled:opacity-30 [&_svg]:size-4";

/** Category tree manager: two levels (§11.8), FR/EN names, add / rename / reorder / delete, optional tile image. */
export function CategoryManager() {
  const t = useTranslations("adminCategories");
  const te = useTranslations("errors");
  const locale = useLocale();
  const qc = useQueryClient();
  const categories = useCategories();
  const tree = buildTree(categories.data ?? []);
  const [editing, setEditing] = useState<{ category?: CatalogCategory; parentId?: string } | null>(null);
  const [deleting, setDeleting] = useState<CatalogCategory | null>(null);
  const [deleteError, setDeleteError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [moveError, setMoveError] = useState<string>();
  const [open, setOpen] = useState<Set<string>>(new Set());

  /** Header menu and category pages pick the change up on their next request. */
  const refresh = async () => {
    await revalidateCatalog({ categories: true }).catch(() => undefined);
    await qc.invalidateQueries({ queryKey: CATEGORIES_KEY });
  };

  async function move(siblings: CatalogCategory[], id: string, delta: -1 | 1) {
    const changes = reorder(siblings, id, delta);
    if (!changes.length) return;
    setBusy(true);
    setMoveError(undefined);
    qc.setQueryData<CatalogCategory[]>(CATEGORIES_KEY, (old) =>
      old?.map((c) => ({ ...c, sortOrder: changes.find((x) => x.id === c.id)?.sortOrder ?? c.sortOrder })),
    );
    try {
      await Promise.all(changes.map((c) => api(`/admin/categories/${c.id}`, { method: "PATCH", body: { sortOrder: c.sortOrder } })));
      toast(t("orderSaved"));
    } catch (e) {
      setMoveError(t("orderFailed", { reason: te(errorKey(e)) }));
    } finally {
      await refresh();
      setBusy(false);
    }
  }

  async function remove() {
    if (!deleting) return;
    setBusy(true);
    setDeleteError(undefined);
    try {
      await api(`/admin/categories/${deleting.id}`, { method: "DELETE" });
      toast(t("deleted", { name: categoryName(deleting, locale) }));
      setDeleting(null);
      await refresh();
    } catch (e) {
      setDeleteError(e instanceof ApiRequestError && e.status === 409 ? t("inUse") : te("generic"));
    } finally {
      setBusy(false);
    }
  }

  const row = (c: CatalogCategory, siblings: CatalogCategory[], i: number, node?: CategoryNode) => {
    const name = categoryName(c, locale);
    const children = node?.children.length ?? 0;
    const expanded = open.has(c.id);
    return (
      <div className={cn("flex min-h-14 flex-wrap items-center gap-x-3 gap-y-1 py-2 pr-3", node ? "pl-2" : "pl-14")}>
        {node &&
          (children ? (
            <button
              type="button"
              className={iconBtn}
              aria-expanded={expanded}
              aria-label={t(expanded ? "collapse" : "expand", { name })}
              onClick={() =>
                setOpen((s) => {
                  const n = new Set(s);
                  if (n.has(c.id)) n.delete(c.id);
                  else n.add(c.id);
                  return n;
                })
              }
            >
              <ChevronRight strokeWidth={1.5} className={cn("transition-transform", expanded && "rotate-90")} />
            </button>
          ) : (
            <span className="size-9" />
          ))}
        <span className="relative flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted">
          {c.imageUrl ? <Image src={c.imageUrl} alt="" fill sizes="40px" className="object-cover" /> : <ImageIcon className="size-4 text-muted-foreground" strokeWidth={1.5} aria-hidden />}
        </span>
        <div className="min-w-40 flex-1">
          <p className="font-medium">{c.nameFr}</p>
          <p className="text-muted-foreground">
            {c.nameEn}
            {node && ` · ${t("subCount", { count: children })}`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <button type="button" className={iconBtn} disabled={busy || i === 0} aria-label={t("moveUp", { name })} title={t("moveUp", { name })} onClick={() => void move(siblings, c.id, -1)}>
            <ArrowUp strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className={iconBtn}
            disabled={busy || i === siblings.length - 1}
            aria-label={t("moveDown", { name })}
            title={t("moveDown", { name })}
            onClick={() => void move(siblings, c.id, 1)}
          >
            <ArrowDown strokeWidth={1.5} />
          </button>
          {node && (
            <Button variant="link" size="sm" className="px-2" onClick={() => setEditing({ parentId: c.id })}>
              {t("addSub")}
            </Button>
          )}
          <Button variant="link" size="sm" className="px-2" onClick={() => setEditing({ category: c })}>
            {t("edit")}
          </Button>
          <Button
            variant="link"
            size="sm"
            className="px-2 text-danger"
            disabled={children > 0}
            title={children > 0 ? t("deleteHasChildren") : undefined}
            onClick={() => {
              setDeleteError(undefined);
              setDeleting(c);
            }}
          >
            {t("delete")}
          </Button>
        </div>
      </div>
    );
  };

  return (
    <>
      <PageHeader title={t("title")} description={t("description")} action={<Button onClick={() => setEditing({})}>{t("add")}</Button>} />
      <div className="overflow-hidden rounded-lg border border-border bg-background">
        {moveError && (
          <p role="alert" className="border-b border-border bg-danger/5 px-4 py-3 text-danger">
            {moveError}
          </p>
        )}
        {categories.isPending ? (
          <RowsPlaceholder label={t("loading")} />
        ) : categories.isError ? (
          <LoadError error={categories.error} onRetry={categories.refetch} />
        ) : tree.length === 0 ? (
          <EmptyState
            icon={FolderTree}
            text={t("empty")}
            action={
              <Button variant="secondary" onClick={() => setEditing({})}>
                {t("add")}
              </Button>
            }
          />
        ) : (
          <ul className="divide-y divide-border">
            {tree.map((top, i) => (
              <li key={top.id}>
                {row(top, tree, i, top)}
                {open.has(top.id) && top.children.length > 0 && (
                  <ul className="divide-y divide-border border-t border-border bg-muted/40">
                    {top.children.map((c, j) => (
                      <li key={c.id}>{row(c, top.children, j)}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <Sheet open={!!editing} onOpenChange={(o) => !o && setEditing(null)}>
        <SheetContent side="center" title={t(editing?.category ? "editTitle" : editing?.parentId ? "addSubTitle" : "addTitle")} closeLabel={t("close")}>
          {editing && (
            <CategoryForm
              category={editing.category}
              parentId={editing.parentId}
              tree={tree}
              onSaved={async (c, created) => {
                toast(t(created ? "created" : "saved", { name: categoryName(c, locale) }));
                if (c.parentId) setOpen((s) => new Set(s).add(c.parentId!));
                setEditing(null);
                await refresh();
              }}
            />
          )}
        </SheetContent>
      </Sheet>

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t("confirmDelete", { name: deleting ? categoryName(deleting, locale) : "" })}
        consequence={t("deleteConsequence")}
        confirmLabel={t("deleteAction")}
        pending={busy}
        error={deleteError}
        onConfirm={() => void remove()}
      />
    </>
  );
}

function CategoryForm({
  category,
  parentId,
  tree,
  onSaved,
}: {
  category?: CatalogCategory;
  parentId?: string;
  tree: CategoryNode[];
  onSaved: (c: CatalogCategory, created: boolean) => Promise<void>;
}) {
  const t = useTranslations("adminCategories");
  const te = useTranslations("errors");
  const locale = useLocale();
  const initial = { nameFr: category?.nameFr ?? "", nameEn: category?.nameEn ?? "", parentId: category?.parentId ?? parentId ?? "", imageUrl: category?.imageUrl ?? "" };
  const [v, setV] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const hasChildren = !!category && !!tree.find((n) => n.id === category.id)?.children.length;
  const msg = (k: string) => (t.has(`errors.${k}`) ? t(`errors.${k}`) : te("invalid"));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErrors({});
    setFormError(undefined);
    const all = { nameFr: v.nameFr, nameEn: v.nameEn, parentId: v.parentId || null, imageUrl: v.imageUrl || null };
    const endOfLevel = nextSortOrder(v.parentId ? (tree.find((n) => n.id === v.parentId)?.children ?? []) : tree);
    // Edit: only the fields that changed (each change is audited), a new parent puts it last there; add: last of its level.
    const body = category
      ? {
          ...Object.fromEntries(Object.entries(all).filter(([k]) => v[k as keyof typeof v] !== initial[k as keyof typeof initial])),
          ...(v.parentId !== initial.parentId && { sortOrder: endOfLevel }),
        }
      : { ...all, sortOrder: endOfLevel };
    if (category && !Object.keys(body).length) return onSaved(category, false);
    const c = await preloadSchemas();
    const parsed = (category ? c.updateCategorySchema : c.createCategorySchema).safeParse(body);
    if (!parsed.success) {
      setErrors(Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), msg(String(i.path[0]))])));
      return;
    }
    setSaving(true);
    try {
      const saved = await api<CatalogCategory>(category ? `/admin/categories/${category.id}` : "/admin/categories", {
        method: category ? "PATCH" : "POST",
        body: parsed.data,
      });
      await onSaved(saved, !category);
    } catch (err) {
      const codes = err instanceof ApiRequestError ? err.body.fields : undefined;
      // D3: PARENT_SELF / PARENT_UNKNOWN / PARENT_NOT_TOP_LEVEL on parentId, HAS_SUBCATEGORIES, IMAGE_URL_INVALID on imageUrl
      if (codes?.parentId || (err instanceof ApiRequestError && err.body.error === "HAS_SUBCATEGORIES")) setErrors({ parentId: t("errors.parentId") });
      else if (codes?.imageUrl) setErrors({ imageUrl: t("errors.imageUrl") });
      else setFormError(te(errorKey(err)));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={submit} noValidate className="flex max-h-[75dvh] flex-col gap-4 overflow-y-auto">
      <Field id="cat-nameFr" label={t("fields.nameFr")} error={errors.nameFr}>
        <Input {...fieldAria("cat-nameFr", errors.nameFr)} lang="fr" value={v.nameFr} onChange={(e) => setV({ ...v, nameFr: e.target.value })} />
      </Field>
      <Field id="cat-nameEn" label={t("fields.nameEn")} error={errors.nameEn}>
        <Input {...fieldAria("cat-nameEn", errors.nameEn)} lang="en" value={v.nameEn} onChange={(e) => setV({ ...v, nameEn: e.target.value })} />
      </Field>
      <Field id="cat-parentId" label={t("fields.parent")} error={errors.parentId} help={t(hasChildren ? "help.parentLocked" : "help.parent")}>
        <select
          {...fieldAria("cat-parentId", errors.parentId, true)}
          disabled={hasChildren}
          value={v.parentId}
          onChange={(e) => setV({ ...v, parentId: e.target.value })}
          className="h-11 w-full rounded-md border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:opacity-60"
        >
          <option value="">{t("topLevel")}</option>
          {tree
            .filter((n) => n.id !== category?.id)
            .map((n) => (
              <option key={n.id} value={n.id}>
                {categoryName(n, locale)}
              </option>
            ))}
        </select>
      </Field>
      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">{t("fields.image")}</p>
        <ImageUpload
          folder="public/categories"
          max={1}
          label={t("fields.image")}
          help={t("help.image")}
          value={v.imageUrl ? [v.imageUrl] : []}
          onChange={(fn) => setV((s) => ({ ...s, imageUrl: fn(s.imageUrl ? [s.imageUrl] : [])[0] ?? "" }))}
          onBusyChange={setUploading}
        />
        {errors.imageUrl && <p className="text-sm text-danger">{errors.imageUrl}</p>}
      </div>
      <FormError message={formError} />
      <Button type="submit" className="self-end" disabled={saving || uploading}>
        {category ? t("save") : t("add")}
      </Button>
    </form>
  );
}

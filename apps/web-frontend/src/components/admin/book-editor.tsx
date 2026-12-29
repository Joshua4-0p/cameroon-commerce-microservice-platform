"use client";

import type { CatalogProduct, CatalogVariant, ProductMutationResponse } from "@repo/contracts";
import { BOOK_FORMATS, type BookFormat } from "@repo/contracts/constants";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CircleCheck, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Badge, ConfirmDialog, DangerZone, DetailsColumns, DetailsHeader, SaveBar, STOCK_TONE } from "@/components/admin/details";
import { ImageUpload } from "@/components/admin/image-upload";
import { toast } from "@/components/admin/toast";
import { Field, FormError, fieldAria } from "@/components/form-field";
import { LoadError } from "@/components/load-error";
import { RowsPlaceholder } from "@/components/rows-placeholder";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ApiRequestError, api } from "@/lib/api";
import { type BookSchema, type BookValues, type EditionValues, isbnState, LANGUAGES, newEdition, toPatch, toValues, validate } from "@/lib/book-form";
import { revalidateCatalog } from "@/lib/catalog-actions";
import { categoryOptions, useCategories } from "@/lib/category-tree";
import { bookStock, stockStatus } from "@/lib/edition";
import { formatXaf, languageName } from "@/lib/format";
import { preloadSchemas } from "@/lib/lazy-schema";
import { cn } from "@/lib/utils";

const control =
  "w-full rounded-md border border-input bg-background px-3 text-base outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 aria-invalid:border-destructive";
const select = cn(control, "h-11");

/** /admin/products/new (no id) and /admin/products/[id]: loads the book, then the §11.6 details form. */
export function BookEditor({ id }: { id?: string }) {
  const t = useTranslations("adminBooks");
  const book = useQuery({
    queryKey: ["admin-product", id],
    queryFn: () => api<CatalogProduct>(`/admin/products/${id}`),
    enabled: !!id,
  });
  if (id && book.isPending)
    return (
      <RowsPlaceholder label={t("loadingBook")} />
    );
  if (id && book.isError) {
    if (!(book.error instanceof ApiRequestError && book.error.status === 404)) return <LoadError error={book.error} onRetry={book.refetch} />;
    return (
      <div className="flex flex-col items-start gap-4">
        <p role="alert">{t("notFound")}</p>
        <Button asChild variant="secondary">
          <Link href="/admin/products">{t("backToBooks")}</Link>
        </Button>
      </div>
    );
  }
  // Keyed: another book (or the new page after a save) starts from its own saved values.
  return <BookForm key={book.data?.id ?? "new"} product={book.data} />;
}

function BookForm({ product }: { product?: CatalogProduct }) {
  const t = useTranslations("adminBooks");
  const te = useTranslations("errors");
  const locale = useLocale();
  const router = useRouter();
  const qc = useQueryClient();
  const categories = useCategories();
  const [current, setCurrent] = useState(product);
  const [saved, setSaved] = useState(() => toValues(product));
  const [values, setValues] = useState(saved);
  const [submitted, setSubmitted] = useState(false);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [deactivating, setDeactivating] = useState(false);
  const [deactivateError, setDeactivateError] = useState<string>();

  // zod and the shared schema arrive after the page (U1); save waits for them if they are not there yet.
  const [schema, setSchema] = useState<BookSchema>();
  useEffect(() => {
    void preloadSchemas().then((c) => setSchema(() => c.createProductSchema));
  }, []);

  const dirty = JSON.stringify(values) !== JSON.stringify(saved);
  const errors = submitted && schema ? validate(values, schema).errors : {};
  const err = (path: string) => serverErrors[path] ?? (errors[path] && (t.has(`errors.${errors[path]}`) ? t(`errors.${errors[path]}`) : te("invalid")));

  const set = <K extends keyof BookValues>(k: K, v: BookValues[K]) => setValues((s) => ({ ...s, [k]: v }));
  const setEdition = (i: number, p: Partial<EditionValues>) =>
    setValues((s) => ({ ...s, variants: s.variants.map((e, j) => (j === i ? { ...e, ...p } : e)) }));

  /** After a save: the server's book becomes the new baseline (form, badges, read-only stock). */
  const adopt = (p: CatalogProduct) => {
    setCurrent(p);
    const v = toValues(p);
    setSaved(v);
    setValues(v);
    setSubmitted(false);
    qc.setQueryData(["admin-product", p.id], p);
    void qc.invalidateQueries({ queryKey: ["admin-products"] });
  };
  // The shop shows the change on its next request; a failed revalidation only delays it (cache minutes).
  // If the slug ever changes, the old product page is expired too (it would stay cached for minutes otherwise).
  const refreshShop = async (r: ProductMutationResponse) => {
    const slugs = new Set([r.revalidate.productSlug, current?.slug].filter((s): s is string => !!s));
    for (const productSlug of slugs) await revalidateCatalog({ productSlug }).catch(() => undefined);
  };

  function mapError(e: unknown) {
    if (!(e instanceof ApiRequestError)) return setFormError(te("network"));
    const { error, issues, fields: codes } = e.body;
    if (error === "ALREADY_EXISTS") return setServerErrors({ variants: t("errors.isbnTaken") });
    if (e.status === 404) return setFormError(t("notFound"));
    if (e.status === 403) return setFormError(te("forbidden"));
    if (codes?.categoryId) return setServerErrors({ categoryId: t("errors.categoryId") }); // D3 CATEGORY_UNKNOWN
    if (codes?.imageUrls) return setServerErrors({ imageUrls: t("errors.imageUrls") }); // D3 IMAGE_URL_INVALID
    // Issues map to their field by full path ("title", "variants.1.isbn13"); anything else is a form-level message.
    const fields = (issues ?? []).filter((i) => i.path.length);
    if (fields.length)
      return setServerErrors(
        Object.fromEntries(
          fields.map((i) => {
            const k = String(i.path.at(-1));
            return [i.path.join("."), t.has(`errors.${k}`) ? t(`errors.${k}`) : te("invalid")];
          }),
        ),
      );
    setFormError(te("generic"));
  }

  async function save() {
    setSubmitted(true);
    setServerErrors({});
    setFormError(undefined);
    const { body } = validate(values, schema ?? (await preloadSchemas()).createProductSchema);
    if (!body) {
      requestAnimationFrame(() => document.querySelector<HTMLElement>("[aria-invalid='true']")?.focus());
      return;
    }
    setSaving(true);
    try {
      if (!current) {
        const res = await api<ProductMutationResponse>("/admin/products", { method: "POST", body });
        await refreshShop(res);
        qc.setQueryData(["admin-product", res.product.id], res.product);
        void qc.invalidateQueries({ queryKey: ["admin-products"] });
        // Next keeps this page's state when it is hidden: start the next "Add book" from a clean form.
        const fresh = toValues();
        setSaved(fresh);
        setValues(fresh);
        setSubmitted(false);
        toast(t("saved"));
        router.replace(`/admin/products/${res.product.id}`);
        return;
      }
      const patch = toPatch(saved, values);
      if (patch) {
        const res = await api<ProductMutationResponse>(`/admin/products/${current.id}`, { method: "PATCH", body: patch });
        await refreshShop(res);
        adopt(res.product);
      } else adopt(current); // only formatting differed (e.g. ISBN hyphens): show the saved values, close the bar
      toast(t("saved"));
    } catch (e) {
      mapError(e);
    } finally {
      setSaving(false);
    }
  }

  async function deactivate() {
    if (!current) return;
    setDeactivating(true);
    setDeactivateError(undefined);
    try {
      const res = await api<ProductMutationResponse>(`/admin/products/${current.id}`, { method: "PATCH", body: { isActive: false } });
      await refreshShop(res);
      // Keep any other unsaved edits; only the status is now saved.
      setCurrent(res.product);
      setSaved((s) => ({ ...s, isActive: false }));
      setValues((s) => ({ ...s, isActive: false }));
      qc.setQueryData(["admin-product", res.product.id], res.product);
      void qc.invalidateQueries({ queryKey: ["admin-products"] });
      setConfirming(false);
      toast(t("deactivatedOne", { title: res.product.title }));
    } catch {
      setDeactivateError(te("generic"));
    } finally {
      setDeactivating(false);
    }
  }

  const base = Number(values.priceXaf.replace(/\s/g, ""));
  const basePrice = values.priceXaf.trim() && Number.isSafeInteger(base) ? formatXaf(base) : "—";
  const stock = current && bookStock(current.variants.filter((v) => v.isActive));
  const field = (path: string, id = `book-${path}`, help?: string) => ({ id, error: err(path), help });
  const aria = (path: string, id = `book-${path}`, help = false) => fieldAria(id, err(path), help);

  return (
    <div className="mx-auto max-w-6xl pb-24">
      <DetailsHeader
        backHref="/admin/products"
        backLabel={t("backToBooks")}
        title={current ? current.title : t("newTitle")}
        badges={
          current && (
            <>
              <Badge tone={current.isActive ? "success" : "neutral"}>{t(current.isActive ? "active" : "inactive")}</Badge>
              {stock && <Badge tone={STOCK_TONE[stock.kind]}>{t(`stockShort.${stock.kind}`)}</Badge>}
            </>
          )
        }
      />
      <div className="mb-4">
        <FormError message={formError} />
      </div>

      <DetailsColumns
        main={
          <>
            <Card>
              <CardTitle>{t("bookInfo")}</CardTitle>
              <Field {...field("title")} label={t("fields.title")}>
                <Input {...aria("title")} value={values.title} onChange={(e) => set("title", e.target.value)} />
              </Field>
              <Field {...field("subtitle")} label={t("fields.subtitle")}>
                <Input {...aria("subtitle")} value={values.subtitle} onChange={(e) => set("subtitle", e.target.value)} />
              </Field>
              <Field {...field("authors", "book-authors", t("help.authors"))} label={t("fields.authors")}>
                <AuthorsInput
                  {...aria("authors", "book-authors", true)}
                  value={values.authors}
                  onChange={(a) => set("authors", a)}
                  removeLabel={(name) => t("removeAuthor", { name })}
                />
              </Field>
              <Field {...field("priceXaf", "book-priceXaf", t("help.basePrice"))} label={t("fields.basePrice")}>
                <Input
                  {...aria("priceXaf", "book-priceXaf", true)}
                  inputMode="numeric"
                  className="max-w-48"
                  value={values.priceXaf}
                  onChange={(e) => set("priceXaf", e.target.value)}
                />
              </Field>
              <Field {...field("description", "book-description", t("help.description"))} label={t("fields.description")}>
                <textarea
                  {...aria("description", "book-description", true)}
                  rows={6}
                  className={cn(control, "py-2")}
                  value={values.description}
                  onChange={(e) => set("description", e.target.value)}
                />
              </Field>
            </Card>

            <Card>
              <div>
                <CardTitle>{t("editionsTitle")}</CardTitle>
                <CardDescription className="mt-1">{t("editionsHelp")}</CardDescription>
              </div>
              {err("variants") && (
                <p role="alert" className="text-sm text-danger">
                  {err("variants")}
                </p>
              )}
              <ul className="flex flex-col gap-4">
                {values.variants.map((e, i) => (
                  <EditionRow
                    key={e.id ?? `new-${i}`}
                    index={i}
                    value={e}
                    saved={current?.variants.find((v) => v.id === e.id)}
                    basePrice={basePrice}
                    err={(f) => err(`variants.${i}.${f}`)}
                    onChange={(p) => setEdition(i, p)}
                    onRemove={
                      e.id || values.variants.length === 1
                        ? undefined
                        : () => setValues((s) => ({ ...s, variants: s.variants.filter((_, j) => j !== i) }))
                    }
                  />
                ))}
              </ul>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                className="self-start"
                disabled={values.variants.length >= 30}
                onClick={() => setValues((s) => ({ ...s, variants: [...s.variants, newEdition(s.variants.some((v) => v.format === "PAPERBACK") ? "HARDCOVER" : "PAPERBACK", s.variants.some((v) => v.language === "fr") ? "en" : "fr")] }))}
              >
                {t("addEdition")}
              </Button>
            </Card>

            <Card>
              <CardTitle>{t("images")}</CardTitle>
              <ImageUpload
                folder="public/products"
                max={12}
                label={t("images")}
                help={t("help.images")}
                value={values.imageUrls}
                onChange={(fn) => setValues((s) => ({ ...s, imageUrls: fn(s.imageUrls) }))}
                onBusyChange={setUploading}
              />
              {err("imageUrls") && <p className="text-sm text-danger">{err("imageUrls")}</p>}
            </Card>
          </>
        }
        side={
          <>
            <Card>
              <CardTitle className="text-base font-medium">{t("statusTitle")}</CardTitle>
              <Field id="book-isActive" label={t("fields.status")} help={t("help.status")}>
                <select
                  {...fieldAria("book-isActive", undefined, true)}
                  className={select}
                  value={values.isActive ? "active" : "inactive"}
                  onChange={(e) => set("isActive", e.target.value === "active")}
                >
                  <option value="active">{t("active")}</option>
                  <option value="inactive">{t("inactive")}</option>
                </select>
              </Field>
              {current?.isActive && (
                <Link href={`/p/${current.slug}`} target="_blank" className="text-sm underline underline-offset-4 hover:text-brand-700">
                  {t("viewInShop")}
                </Link>
              )}
            </Card>
            <Card>
              <CardTitle className="text-base font-medium">{t("categoryTitle")}</CardTitle>
              <Field {...field("categoryId", "book-categoryId", t("help.category"))} label={t("fields.category")}>
                <select {...aria("categoryId", "book-categoryId", true)} className={select} value={values.categoryId} onChange={(e) => set("categoryId", e.target.value)}>
                  <option value="">{categories.isPending ? t("loadingCategories") : t("chooseCategory")}</option>
                  {categoryOptions(categories.data ?? [], locale).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </Field>
            </Card>
            <Card>
              <CardTitle className="text-base font-medium">{t("organisation")}</CardTitle>
              <Field {...field("publisher")} label={t("fields.publisher")}>
                <Input {...aria("publisher")} value={values.publisher} onChange={(e) => set("publisher", e.target.value)} />
              </Field>
              <div className="grid grid-cols-2 gap-4">
                <Field {...field("publishedYear")} label={t("fields.year")}>
                  <Input {...aria("publishedYear")} inputMode="numeric" value={values.publishedYear} onChange={(e) => set("publishedYear", e.target.value)} />
                </Field>
                <Field {...field("pageCount")} label={t("fields.pages")}>
                  <Input {...aria("pageCount")} inputMode="numeric" value={values.pageCount} onChange={(e) => set("pageCount", e.target.value)} />
                </Field>
              </div>
            </Card>
          </>
        }
      />

      {current?.isActive && (
        <DangerZone>
          <Button type="button" variant="outline" className="text-danger" onClick={() => setConfirming(true)}>
            {t("deactivateBook")}
          </Button>
        </DangerZone>
      )}

      <SaveBar
        dirty={dirty}
        saving={saving}
        saveLabel={t("save")}
        note={uploading ? t("waitUploads") : undefined}
        onSave={() => void save()}
        onDiscard={() => {
          setValues(saved);
          setSubmitted(false);
          setServerErrors({});
          setFormError(undefined);
        }}
      />
      {current && (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title={t("confirmDeactivate", { title: current.title })}
          consequence={t("deactivateConsequenceOne")}
          confirmLabel={t("deactivateBook")}
          pending={deactivating}
          error={deactivateError}
          onConfirm={() => void deactivate()}
        />
      )}
    </div>
  );
}

/** Authors as tags: Enter or a comma adds the name, Backspace in the empty field removes the last one. */
function AuthorsInput({
  value,
  onChange,
  removeLabel,
  ...inputProps
}: {
  value: string[];
  onChange: (a: string[]) => void;
  removeLabel: (name: string) => string;
  id: string;
  "aria-invalid"?: boolean;
  "aria-describedby"?: string;
}) {
  const [draft, setDraft] = useState("");
  const add = (text = draft) => {
    const name = text.trim();
    if (name && !value.includes(name)) onChange([...value, name]);
    setDraft("");
  };
  return (
    <div
      className={cn(
        "flex min-h-11 flex-wrap items-center gap-2 rounded-md border border-input bg-background px-2 py-1.5 focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/40",
        inputProps["aria-invalid"] && "border-destructive",
      )}
    >
      {value.map((a, i) => (
        <span key={a} className="inline-flex h-8 items-center gap-1 rounded-full bg-muted pr-1 pl-3 text-sm">
          {a}
          <button
            type="button"
            aria-label={removeLabel(a)}
            onClick={() => onChange(value.filter((_, j) => j !== i))}
            className="inline-flex size-6 items-center justify-center rounded-full outline-none hover:bg-background focus-visible:ring-[3px] focus-visible:ring-ring [&_svg]:size-4"
          >
            <X strokeWidth={1.5} />
          </button>
        </span>
      ))}
      <input
        {...inputProps}
        value={draft}
        onChange={(e) => (e.target.value.endsWith(",") ? add(e.target.value.slice(0, -1)) : setDraft(e.target.value))}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            add();
          } else if (e.key === "Backspace" && !draft && value.length) onChange(value.slice(0, -1));
        }}
        onBlur={() => add()}
        className="h-8 min-w-40 flex-1 bg-transparent px-1 text-base outline-none"
      />
    </div>
  );
}

/** One edition (format × language, its ISBN-13 = SKU): a row of labelled fields that wraps on tablets. */
function EditionRow({
  index,
  value: e,
  saved,
  basePrice,
  err,
  onChange,
  onRemove,
}: {
  index: number;
  value: EditionValues;
  saved?: CatalogVariant;
  basePrice: string;
  err: (field: string) => string | undefined;
  onChange: (p: Partial<EditionValues>) => void;
  onRemove?: () => void;
}) {
  const t = useTranslations("adminBooks");
  const tc = useTranslations("catalog");
  const locale = useLocale();
  const id = (f: string) => `ed-${index}-${f}`;
  const isbn = isbnState(e.isbn13);
  // The live checksum message is the most precise one; schema/duplicate errors otherwise.
  const isbnError = (isbn === "invalid" ? t("errors.isbnInvalid") : undefined) ?? err("isbn13");
  const languages = LANGUAGES.includes(e.language) ? LANGUAGES : [...LANGUAGES, e.language];
  const status = saved && stockStatus(saved.stockAvailable, saved.lowStockThreshold);
  const name = `${languageName(e.language, locale)} · ${tc(`formats.${e.format}`)}`;

  return (
    <li className="rounded-lg border border-border p-4" aria-label={name}>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h3 className="mr-auto font-medium">{name}</h3>
        {saved ? status && <Badge tone={STOCK_TONE[status.kind]}>{t(`stockShort.${status.kind}`)}</Badge> : <Badge tone="info">{t("newEdition")}</Badge>}
        <label className="inline-flex h-9 items-center gap-2 rounded-full border border-border px-3">
          <input type="checkbox" checked={e.isActive} onChange={(ev) => onChange({ isActive: ev.target.checked })} className="size-4 accent-black" />
          {t("fields.editionActive")}
        </label>
        {onRemove && (
          <Button type="button" variant="link" size="sm" onClick={onRemove}>
            {t("removeEdition")}
          </Button>
        )}
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <Field id={id("format")} label={t("fields.format")}>
          <select id={id("format")} className={select} value={e.format} onChange={(ev) => onChange({ format: ev.target.value as BookFormat })}>
            {BOOK_FORMATS.map((f) => (
              <option key={f} value={f}>
                {tc(`formats.${f}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field id={id("language")} label={t("fields.language")}>
          <select id={id("language")} className={select} value={e.language} onChange={(ev) => onChange({ language: ev.target.value })}>
            {languages.map((l) => (
              <option key={l} value={l}>
                {languageName(l, locale)}
              </option>
            ))}
          </select>
        </Field>
        <Field
          id={id("isbn13")}
          label={t("fields.isbn")}
          error={isbnError}
          help={isbn === "valid" ? t("isbnValid") : t("help.isbn", { count: e.isbn13.replace(/\D/g, "").length })}
        >
          <div className="relative">
            <Input
              {...fieldAria(id("isbn13"), isbnError, true)}
              inputMode="numeric"
              autoComplete="off"
              value={e.isbn13}
              onChange={(ev) => onChange({ isbn13: ev.target.value })}
              className="pr-10 tabular-nums"
            />
            {isbn === "valid" && <CircleCheck className="absolute top-1/2 right-3 size-5 -translate-y-1/2 text-success" strokeWidth={1.5} aria-hidden />}
          </div>
        </Field>
        <Field id={id("priceXaf")} label={t("fields.editionPrice")} error={err("priceXaf")} help={e.priceXaf.trim() ? undefined : t("help.usesBasePrice", { price: basePrice })}>
          <Input
            {...fieldAria(id("priceXaf"), err("priceXaf"), !e.priceXaf.trim())}
            inputMode="numeric"
            placeholder={basePrice}
            value={e.priceXaf}
            onChange={(ev) => onChange({ priceXaf: ev.target.value })}
          />
        </Field>
        <Field id={id("lowStockThreshold")} label={t("fields.lowStock")} error={err("lowStockThreshold")} help={t("help.lowStock")}>
          <Input
            {...fieldAria(id("lowStockThreshold"), err("lowStockThreshold"), true)}
            inputMode="numeric"
            value={e.lowStockThreshold}
            onChange={(ev) => onChange({ lowStockThreshold: ev.target.value })}
          />
        </Field>
        {saved ? (
          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium">{t("fields.stock")}</p>
            <p className="flex h-11 items-center tabular-nums">{t("stockLine", { onHand: saved.stockOnHand, available: saved.stockAvailable })}</p>
            <p className="text-sm text-muted-foreground">
              {t.rich("help.stockReadOnly", {
                link: (c) => (
                  <Link href={`/admin/inventory?q=${saved.isbn13}`} className="text-foreground underline underline-offset-4 hover:text-brand-700">
                    {c}
                  </Link>
                ),
              })}
            </p>
          </div>
        ) : (
          <Field id={id("stockOnHand")} label={t("fields.openingStock")} error={err("stockOnHand")} help={t("help.openingStock")}>
            <Input
              {...fieldAria(id("stockOnHand"), err("stockOnHand"), true)}
              inputMode="numeric"
              placeholder="0"
              value={e.stockOnHand}
              onChange={(ev) => onChange({ stockOnHand: ev.target.value })}
            />
          </Field>
        )}
      </div>
    </li>
  );
}

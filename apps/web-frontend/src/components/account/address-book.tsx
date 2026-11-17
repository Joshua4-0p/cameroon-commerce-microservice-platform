"use client";

import type { AddressListResponse, SavedAddress } from "@repo/contracts";
import { MAX_ADDRESSES_PER_USER } from "@repo/contracts/constants";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, MapPin } from "lucide-react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { AddressFields } from "@/components/address-fields";
import { ConfirmDialog } from "@/components/admin/details";
import { Toaster, toast } from "@/components/admin/toast";
import { FormError } from "@/components/form-field";
import { useUser } from "@/components/session-provider";
import { QuoteLine, useShippingQuote } from "@/components/shipping-quote";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { type AddressField, type AddressFormValue, addressErrors, emptyAddress, fromSaved, issueFields, toAddressBody } from "@/lib/address";
import { ApiRequestError, api } from "@/lib/api";
import { locName, quoteInput } from "@/lib/locations";
import { formatPhone, phoneDigits } from "@/lib/phone";

const KEY = ["me", "addresses"];

/** Account > Addresses (F07): default first with a badge, add / edit / set default / delete. */
export function AddressBook() {
  const t = useTranslations("addresses");
  const te = useTranslations("errors");
  const qc = useQueryClient();
  const list = useQuery({ queryKey: KEY, queryFn: () => api<AddressListResponse>("/me/addresses") });
  const items = list.data?.items ?? [];
  const [editing, setEditing] = useState<SavedAddress | "new" | null>(null);
  const [deleting, setDeleting] = useState<SavedAddress | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string>();
  const full = items.length >= MAX_ADDRESSES_PER_USER;
  const name = (a: SavedAddress) => a.label || t("untitled");
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });

  async function makeDefault(a: SavedAddress) {
    setBusy(a.id);
    try {
      await api(`/me/addresses/${a.id}/default`, { method: "POST" });
      toast(t("defaultSaved", { name: name(a) }));
    } catch (e) {
      toast(e instanceof ApiRequestError && e.status === 409 ? t("conflict") : te(e instanceof ApiRequestError ? "generic" : "network"));
    } finally {
      await refresh();
      setBusy(null);
    }
  }

  async function remove() {
    if (!deleting) return;
    setBusy(deleting.id);
    setDeleteError(undefined);
    try {
      await api(`/me/addresses/${deleting.id}`, { method: "DELETE" });
      toast(t("deleted", { name: name(deleting) }));
      setDeleting(null);
      await refresh();
    } catch (e) {
      setDeleteError(e instanceof ApiRequestError && e.status === 409 ? t("conflict") : te(e instanceof ApiRequestError ? "generic" : "network"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex max-w-4xl flex-col gap-8">
      <div>
        <Link href="/account" className="inline-flex items-center gap-2 text-sm underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring [&_svg]:size-4">
          <ArrowLeft aria-hidden strokeWidth={1.5} />
          {t("back")}
        </Link>
        <div className="mt-4 flex flex-wrap items-end justify-between gap-4">
          <h1 className="text-[28px] md:text-[40px]">{t("title")}</h1>
          <Button onClick={() => setEditing("new")} disabled={full || list.isPending}>
            {t("add")}
          </Button>
        </div>
        {full && <p className="mt-2 text-sm text-muted-foreground">{t("full", { max: MAX_ADDRESSES_PER_USER })}</p>}
      </div>

      {list.isPending ? (
        <p role="status" className="text-muted-foreground">
          {t("loading")}
        </p>
      ) : list.isError ? (
        <p role="alert" className="text-danger">
          {te("generic")}
        </p>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-4 rounded-3xl bg-muted px-6 py-14 text-center">
          <MapPin className="size-12 text-muted-foreground" strokeWidth={1} aria-hidden />
          <p className="text-muted-foreground">{t("empty")}</p>
        </div>
      ) : (
        <ul className="grid gap-4 md:grid-cols-2">
          {items.map((a) => (
            <AddressCard
              key={a.id}
              address={a}
              name={name(a)}
              busy={busy === a.id}
              onEdit={() => setEditing(a)}
              onDefault={() => void makeDefault(a)}
              onDelete={() => {
                setDeleteError(undefined);
                setDeleting(a);
              }}
            />
          ))}
        </ul>
      )}

      {editing && (
        <AddressDialog
          key={editing === "new" ? "new" : editing.id}
          address={editing === "new" ? undefined : editing}
          first={items.length === 0}
          onClose={() => setEditing(null)}
          onSaved={async (a, created) => {
            toast(t(created ? "created" : "saved", { name: name(a) }));
            setEditing(null);
            await refresh();
          }}
        />
      )}

      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title={t("confirmDelete", { name: deleting ? name(deleting) : "" })}
        consequence={t(deleting?.isDefault && items.length > 1 ? "deleteDefaultConsequence" : "deleteConsequence")}
        confirmLabel={t("delete")}
        pending={!!busy}
        error={deleteError}
        onConfirm={() => void remove()}
      />
      <Toaster />
    </div>
  );
}

function AddressCard({
  address: a,
  name,
  busy,
  onEdit,
  onDefault,
  onDelete,
}: {
  address: SavedAddress;
  name: string;
  busy: boolean;
  onEdit: () => void;
  onDefault: () => void;
  onDelete: () => void;
}) {
  const t = useTranslations("addresses");
  const locale = useLocale();
  const form = fromSaved(a, locale);
  const quote = useShippingQuote(quoteInput(form));
  const n = (x?: { name: string; nameEn?: string }) => (x ? locName(x, locale) : undefined);
  const quarter = a.quarter ? n(a.quarter) : a.quarterText;
  return (
    <li className="flex flex-col gap-4 rounded-xl border border-border p-5">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-medium">{name}</h2>
        {a.isDefault && <span className="rounded-full bg-black px-2.5 py-1 text-xs font-medium text-white">{t("default")}</span>}
      </div>
      <div className="flex flex-col gap-1 text-sm">
        <p>{[quarter, n(a.city)].filter(Boolean).join(", ")}</p>
        <p className="text-muted-foreground">{[n(a.subdivision), n(a.division), n(a.region)].filter(Boolean).join(", ")}</p>
        <p>{t("landmarkLine", { landmark: a.landmark })}</p>
        <p className="text-muted-foreground">
          {t("recipientLine", { name: a.recipientName, phone: `+237 ${formatPhone(phoneDigits(a.recipientPhone))}` })}
        </p>
      </div>
      <QuoteLine state={quote} place={quarter || n(a.city) || ""} exact />
      <div className="mt-auto flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button variant="link" size="sm" onClick={onEdit} aria-label={t("editOf", { name })}>
          {t("edit")}
        </Button>
        {!a.isDefault && (
          <Button variant="link" size="sm" onClick={onDefault} disabled={busy} aria-label={t("makeDefaultOf", { name })}>
            {t("makeDefault")}
          </Button>
        )}
        <Button variant="link" size="sm" className="text-danger" onClick={onDelete} aria-label={t("deleteOf", { name })}>
          {t("delete")}
        </Button>
      </div>
    </li>
  );
}

function AddressDialog({
  address,
  first,
  onClose,
  onSaved,
}: {
  address?: SavedAddress;
  first: boolean;
  onClose: () => void;
  onSaved: (a: SavedAddress, created: boolean) => Promise<void>;
}) {
  const t = useTranslations("addresses");
  const ta = useTranslations("addressForm");
  const te = useTranslations("errors");
  const tu = useTranslations("adminUi");
  const locale = useLocale();
  const user = useUser();
  const [initial] = useState<AddressFormValue>(() => (address ? fromSaved(address, locale) : emptyAddress(user)));
  const [value, setValue] = useState(initial);
  const [submitted, setSubmitted] = useState(false);
  const [server, setServer] = useState<AddressField[]>([]);
  const [serverText, setServerText] = useState<Partial<Record<AddressField, string>>>({});
  const [formError, setFormError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const dirty = JSON.stringify(value) !== JSON.stringify(initial);
  const invalid = [...new Set([...(submitted ? addressErrors(value) : []), ...server])];
  // After the render that marks the fields: focus the first wrong one.
  const [focusTick, setFocusTick] = useState(0);
  useEffect(() => {
    if (focusTick) formRef.current?.querySelector<HTMLElement>("[aria-invalid='true']")?.focus();
  }, [focusTick]);
  const focusFirstError = () => setFocusTick((n) => n + 1);

  const close = () => {
    if (!dirty || window.confirm(tu("leave"))) onClose();
  };
  const change = (v: AddressFormValue) => {
    setValue(v);
    setServer([]);
    setServerText({});
    setFormError(undefined);
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    setFormError(undefined);
    if (addressErrors(value).length) return focusFirstError();
    setSaving(true);
    try {
      const saved = await api<SavedAddress>(address ? `/me/addresses/${address.id}` : "/me/addresses", {
        method: address ? "PUT" : "POST",
        body: toAddressBody(value),
      });
      await onSaved(saved, !address);
    } catch (err) {
      if (!(err instanceof ApiRequestError)) setFormError(te("network"));
      else if (err.status === 400) {
        // zod issues from the gateway, or a service-side "<field>: <message>" (e.g. a place switched off meanwhile)
        const text = typeof err.body.message === "string" ? err.body.message : "";
        const prefix = /^(\w+): /.exec(text)?.[1];
        const fields = issueFields(err.body.issues ?? (prefix ? [{ path: [prefix] }] : []));
        if (fields.length) {
          setServer(fields);
          const why = /no longer available/i.test(text) ? "unavailable" : /does not match/i.test(text) ? "mismatch" : undefined;
          if (prefix && why) setServerText({ [fields[0]]: ta(`errors.${why}`) });
          focusFirstError();
        } else setFormError(t("mismatch")); // ids not on one path: the lists changed meanwhile
      } else if (err.status === 409) setFormError(/at most/i.test(String(err.body.message)) ? t("full", { max: MAX_ADDRESSES_PER_USER }) : t("conflict"));
      else setFormError(te("generic"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Sheet open onOpenChange={(o) => !o && close()}>
      <SheetContent side="center" title={t(address ? "editTitle" : "addTitle")} closeLabel={t("close")} className="max-w-2xl">
        <form ref={formRef} onSubmit={submit} noValidate className="-mx-1 flex max-h-[75dvh] flex-col gap-4 overflow-y-auto px-1 pb-1">
          <div className="flex flex-col gap-2">
            <Label htmlFor="address-label">{ta("label")}</Label>
            <Input
              id="address-label"
              placeholder={ta("labelPlaceholder")}
              maxLength={40}
              value={value.label}
              aria-invalid={invalid.includes("label") || undefined}
              onChange={(e) => change({ ...value, label: e.target.value })}
            />
          </div>
          <AddressFields value={value} onChange={change} invalid={invalid} messages={serverText} />
          <label className="flex items-start gap-3 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-black"
              checked={value.isDefault || first}
              disabled={address?.isDefault || first}
              onChange={(e) => change({ ...value, isDefault: e.target.checked })}
            />
            <span>
              {t("makeDefaultLabel")}
              {(address?.isDefault || first) && <span className="block text-muted-foreground">{t(first ? "firstIsDefault" : "isDefault")}</span>}
            </span>
          </label>
          <FormError message={formError} />
          <div className="flex flex-wrap justify-end gap-3">
            <Button type="button" variant="outline" onClick={close}>
              {tu("cancel")}
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? tu("saving") : t("saveAddress")}
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}

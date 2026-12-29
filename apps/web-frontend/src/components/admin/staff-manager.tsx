"use client";

import type { AuthUser, InviteStaffResponse, inviteStaffSchema, StaffListResponse, StaffRole, z } from "@repo/contracts";
import { STAFF_ROLES } from "@repo/contracts/constants";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Users } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { ConfirmDialog } from "@/components/admin/details";
import { EmailForm } from "@/components/admin/email-form";
import { EmptyState, PageHeader } from "@/components/admin/page-header";
import { toast } from "@/components/admin/toast";
import { Field, FormError, fieldAria, useFormErrors } from "@/components/form-field";
import { PhoneInput } from "@/components/phone-input";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent } from "@/components/ui/lazy-sheet";
import { LoadError } from "@/components/load-error";
import { RowsPlaceholder } from "@/components/rows-placeholder";
import { api, errorKey } from "@/lib/api";
import { lazyResolver } from "@/lib/lazy-schema";
import { formatPhone, phoneDigits } from "@/lib/phone";
import { cn } from "@/lib/utils";

const select =
  "h-10 rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40 disabled:opacity-50";

/** Staff index page (§11.6 index shape): title + one primary action, table, empty state. */
export function StaffManager({ currentUserId }: { currentUserId: string }) {
  const t = useTranslations("staff");
  const tr = useTranslations("roles");
  const te = useTranslations("errors");
  const qc = useQueryClient();
  const [inviting, setInviting] = useState(false);
  const [editingEmail, setEditingEmail] = useState<AuthUser | null>(null);
  const [deactivating, setDeactivating] = useState<AuthUser | null>(null);
  // §11.6: a failed change is said on the page (or in the open confirmation), never only in a toast
  const [error, setError] = useState<string>();

  const staff = useQuery({ queryKey: ["staff"], queryFn: () => api<StaffListResponse>("/admin/staff") });
  // One field per request: the gateway audits role and status changes as separate transactions (T1a).
  const update = useMutation({
    mutationFn: ({ id, ...body }: { id: string; role?: StaffRole; isActive?: boolean }) =>
      api<{ user: AuthUser }>(`/admin/staff/${id}`, { method: "PATCH", body }),
    onMutate: () => setError(undefined),
    onSuccess: ({ user }, vars) => {
      qc.setQueryData<StaffListResponse>(["staff"], (old) => old && { items: old.items.map((u) => (u.id === user.id ? user : u)) });
      setDeactivating(null);
      toast(vars.role ? t("roleSaved", { name: user.fullName }) : t(user.isActive ? "activated" : "deactivated", { name: user.fullName }));
    },
    onError: (e) => setError(te(errorKey(e))),
  });

  const inviteButton = <Button onClick={() => setInviting(true)}>{t("invite")}</Button>;
  const items = staff.data?.items ?? [];

  return (
    <>
      <PageHeader title={t("title")} description={t("description")} action={inviteButton} />
      <div className="overflow-hidden rounded-lg border border-border bg-background">
        {staff.isPending ? (
          <RowsPlaceholder label={t("loading")} />
        ) : staff.isError ? (
          <LoadError error={staff.error} onRetry={staff.refetch} />
        ) : items.length === 0 ? (
          <EmptyState
            icon={Users}
            text={t("empty")}
            action={
              <Button variant="secondary" onClick={() => setInviting(true)}>
                {t("invite")}
              </Button>
            }
          />
        ) : (
          <div className="relative overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-border bg-muted text-muted-foreground">
                <tr>
                  <th className="h-10 px-4 font-medium">{t("name")}</th>
                  <th className="h-10 px-4 font-medium">{t("phone")}</th>
                  <th className="h-10 px-4 font-medium">{t("role")}</th>
                  <th className="h-10 px-4 font-medium">{t("status")}</th>
                  <th className="h-10 px-4 font-medium">
                    <span className="sr-only">{t("actions")}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((u) => {
                  const self = u.id === currentUserId;
                  return (
                    <tr key={u.id} className="h-12 border-b border-border last:border-0">
                      <td className="px-4 py-2">
                        <p className="font-medium">
                          {u.fullName} {self && <span className="text-muted-foreground">({t("you")})</span>}
                        </p>
                        <p className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
                          {u.email ?? t("noEmail")}
                          <button
                            type="button"
                            onClick={() => setEditingEmail(u)}
                            className="text-foreground underline underline-offset-4 outline-none hover:text-brand-700 focus-visible:ring-[3px] focus-visible:ring-ring"
                          >
                            {t(u.email ? "editEmail" : "addEmail")}
                            <span className="sr-only">, {u.fullName}</span>
                          </button>
                        </p>
                      </td>
                      <td className="px-4 py-2 whitespace-nowrap tabular-nums">{formatPhone(phoneDigits(u.phone))}</td>
                      <td className="px-4 py-2">
                        <select
                          aria-label={t("roleOf", { name: u.fullName })}
                          className={select}
                          value={u.role}
                          disabled={self || update.isPending}
                          onChange={(e) => update.mutate({ id: u.id, role: e.target.value as StaffRole })}
                        >
                          {STAFF_ROLES.map((r) => (
                            <option key={r} value={r}>
                              {tr(r)}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="px-4 py-2">
                        <Badge tone={u.isActive ? "success" : "neutral"}>{t(u.isActive ? "active" : "inactive")}</Badge>
                        {u.mustChangePassword && <span className="ml-2 text-xs text-muted-foreground">{t("pendingPassword")}</span>}
                      </td>
                      <td className="px-4 py-2 text-right">
                        {!self && (
                          <Button
                            variant="link"
                            size="sm"
                            disabled={update.isPending}
                            onClick={() => (u.isActive ? setDeactivating(u) : update.mutate({ id: u.id, isActive: true }))}
                          >
                            {t(u.isActive ? "deactivate" : "activate")}
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      {error && !deactivating && (
        <p role="alert" className="mt-3 text-danger">
          {error}
        </p>
      )}

      <ConfirmDialog
        open={!!deactivating}
        onOpenChange={(o) => !o && !update.isPending && setDeactivating(null)}
        title={t("deactivateTitle", { name: deactivating?.fullName ?? "" })}
        consequence={t("deactivateConsequence")}
        confirmLabel={t("deactivate")}
        pending={update.isPending}
        error={deactivating ? error : undefined}
        onConfirm={() => deactivating && update.mutate({ id: deactivating.id, isActive: false })}
      />

      <Sheet open={!!editingEmail} onOpenChange={(o) => !o && setEditingEmail(null)}>
        <SheetContent side="center" title={t("emailTitle", { name: editingEmail?.fullName ?? "" })} closeLabel={t("close")}>
          {editingEmail && (
            <EmailForm
              path={`/admin/staff/${editingEmail.id}`}
              initial={editingEmail.email}
              onSaved={(user) => {
                qc.setQueryData<StaffListResponse>(["staff"], (old) => old && { items: old.items.map((x) => (x.id === user.id ? user : x)) });
                toast(t("emailSaved", { name: user.fullName }));
                setEditingEmail(null);
              }}
            />
          )}
        </SheetContent>
      </Sheet>

      <Sheet open={inviting} onOpenChange={setInviting}>
        <SheetContent side="center" title={t("inviteTitle")} closeLabel={t("close")}>
          {inviting && (
            <InviteForm
              onInvited={(user) => {
                qc.setQueryData<StaffListResponse>(["staff"], (old) => old && { items: [...old.items, user] });
                toast(t("invited", { name: user.fullName }));
              }}
              onDone={() => setInviting(false)}
            />
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}

function InviteForm({ onInvited, onDone }: { onInvited: (u: AuthUser) => void; onDone: () => void }) {
  const t = useTranslations("staff");
  const tf = useTranslations("fields");
  const tr = useTranslations("roles");
  const tl = useTranslations("locale");
  const locale = useLocale() as "fr" | "en";
  const [rootError, setRootError] = useState<string>();
  const [result, setResult] = useState<InviteStaffResponse>();
  const [copied, setCopied] = useState(false);
  const form = useForm<z.input<typeof inviteStaffSchema>, unknown, z.output<typeof inviteStaffSchema>>({
    resolver: lazyResolver((c) => c.inviteStaffSchema),
    defaultValues: { fullName: "", phone: "", email: "", role: "SUPPORT_AGENT", locale },
  });
  const { fieldError, apiError } = useFormErrors(form);

  const onSubmit = form.handleSubmit(async (values) => {
    setRootError(undefined);
    try {
      const res = await api<InviteStaffResponse>("/admin/staff", { method: "POST", body: values });
      setResult(res);
      onInvited(res.user);
    } catch (e) {
      setRootError(apiError(e, { ALREADY_EXISTS: ["phone", "alreadyExists"] }));
    }
  });

  if (result) {
    // Shown once: the gateway never returns this password again.
    return (
      <div className="flex flex-col gap-4 text-sm">
        <p>{t("tempPasswordIntro", { name: result.user.fullName, phone: result.user.phone })}</p>
        <div className="flex items-center gap-2 rounded-md border border-border bg-muted p-3">
          <code className="flex-1 font-mono text-base break-all" aria-label={t("tempPassword")}>
            {result.temporaryPassword}
          </code>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              void navigator.clipboard.writeText(result.temporaryPassword).then(() => setCopied(true));
            }}
          >
            {copied ? <Check strokeWidth={1.5} aria-hidden /> : <Copy strokeWidth={1.5} aria-hidden />}
            {copied ? t("copied") : t("copy")}
          </Button>
        </div>
        <p className="text-muted-foreground">{t("tempPasswordOnce")}</p>
        <Button variant="outline" className="self-end" onClick={onDone}>
          {t("done")}
        </Button>
      </div>
    );
  }

  const phoneError = fieldError("phone");
  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
      <Field id="inv-fullName" label={tf("fullName")} error={fieldError("fullName")}>
        <Input {...fieldAria("inv-fullName", fieldError("fullName"))} {...form.register("fullName")} />
      </Field>
      <Field id="inv-phone" label={tf("phone")} error={phoneError}>
        <Controller
          control={form.control}
          name="phone"
          render={({ field }) => <PhoneInput {...fieldAria("inv-phone", phoneError)} value={field.value} onChange={field.onChange} onBlur={field.onBlur} />}
        />
      </Field>
      <Field id="inv-email" label={tf("emailOptional")} error={fieldError("email")}>
        <Input type="email" {...fieldAria("inv-email", fieldError("email"))} {...form.register("email")} />
      </Field>
      <Field id="inv-role" label={t("role")} help={t("roleHelp")}>
        <select {...fieldAria("inv-role", undefined, true)} className={cn(select, "h-11 text-base")} {...form.register("role")}>
          {STAFF_ROLES.map((r) => (
            <option key={r} value={r}>
              {tr(r)}
            </option>
          ))}
        </select>
      </Field>
      <Field id="inv-locale" label={tl("label")}>
        <select id="inv-locale" className={cn(select, "h-11 text-base")} {...form.register("locale")}>
          <option value="fr">{tl("fr")}</option>
          <option value="en">{tl("en")}</option>
        </select>
      </Field>
      <FormError message={rootError} />
      <Button type="submit" className="self-end" disabled={form.formState.isSubmitting}>
        {t("sendInvite")}
      </Button>
    </form>
  );
}

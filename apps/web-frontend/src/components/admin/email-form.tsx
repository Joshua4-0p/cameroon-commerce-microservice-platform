"use client";

import type { AuthUser } from "@repo/contracts";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { Field, fieldAria } from "@/components/form-field";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiRequestError, api } from "@/lib/api";

/**
 * A staff member's email (where admin notification emails go). `path`: PATCH /admin/profile (one's own) or
 * /admin/staff/:id (ADMIN, anyone's). Empty removes it. The gateway validates; its 400/409 show next to the field.
 */
export function EmailForm({ path, initial, onSaved }: { path: string; initial?: string; onSaved: (user: AuthUser) => void }) {
  const t = useTranslations("staff");
  const te = useTranslations("errors");
  const id = useId();
  const [value, setValue] = useState(initial ?? "");
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const dirty = value.trim() !== (initial ?? "");

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving || !dirty) return;
    setSaving(true);
    setError(undefined);
    try {
      const { user } = await api<{ user: AuthUser }>(path, { method: "PATCH", body: { email: value.trim() } });
      onSaved(user);
    } catch (err) {
      setError(
        !(err instanceof ApiRequestError)
          ? te("network")
          : err.status === 400
            ? te("fields.email")
            : err.status === 409
              ? t("emailTaken")
              : err.status === 403
                ? te("forbidden")
                : te("generic"),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-3">
      <Field id={id} label={t("email")} help={t("emailHelp")} error={error}>
        <Input {...fieldAria(id, error, true)} type="email" autoComplete="email" value={value} onChange={(e) => setValue(e.target.value)} />
      </Field>
      <Button type="submit" variant="secondary" size="sm" className="self-end" disabled={saving || !dirty}>
        {saving ? t("saving") : value.trim() || !initial ? t("saveEmail") : t("removeEmail")}
      </Button>
    </form>
  );
}

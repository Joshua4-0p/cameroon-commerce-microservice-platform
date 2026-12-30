"use client";

import { useTranslations } from "next-intl";
import type * as React from "react";
import type { FieldValues, Path, UseFormReturn } from "react-hook-form";
import { Label } from "@/components/ui/label";
import { ApiRequestError, errorKey } from "@/lib/api";

/** Label + control + help line + error next to the field (§11.6). Wire the control with `fieldAria`. */
export function Field({
  id,
  label,
  help,
  error,
  children,
}: {
  id: string;
  label: string;
  help?: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {help && !error && (
        <p id={`${id}-help`} className="text-sm text-muted-foreground">
          {help}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="text-sm text-danger">
          {error}
        </p>
      )}
    </div>
  );
}

/** id + aria props for the control inside <Field>. */
export const fieldAria = (id: string, error?: string, help?: boolean) => ({
  id,
  "aria-invalid": error ? true : undefined,
  "aria-describedby": error ? `${id}-error` : help ? `${id}-help` : undefined,
});

/** Banner for errors that belong to no single field (wrong credentials, rate limit, network). */
export function FormError({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-md border border-danger/30 bg-danger/5 px-3 py-2 text-sm text-danger">
      {message}
    </p>
  );
}

type Codes<T extends FieldValues> = Record<string, [Path<T> | "root", string]>;

/**
 * Translated field errors for a react-hook-form form validated by a @repo/contracts schema.
 * Zod and backend messages are English developer text and are never shown (T1a contract): client-side errors
 * show `errors.fields.<name>`; gateway errors are mapped by zod issue path or by code (`codes`, e.g.
 * { ALREADY_EXISTS: ["phone", "alreadyExists"] }, or "INVALID_ARGUMENT:<field>" for a service field error),
 * and the rest become a form-level message.
 */
export function useFormErrors<T extends FieldValues>(form: UseFormReturn<T>) {
  const t = useTranslations("errors");
  const fieldMsg = (name: string) => (t.has(`fields.${name}`) ? t(`fields.${name}`) : t("invalid"));
  const { errors } = form.formState;

  const fieldError = (name: Path<T>): string | undefined => {
    const e = errors[name];
    if (!e) return undefined;
    return e.type === "server" ? String(e.message) : fieldMsg(name);
  };

  const apiError = (err: unknown, codes: Codes<T> = {}): string | undefined => {
    if (!(err instanceof ApiRequestError)) return t("network");
    const { error, issues, fields } = err.body;
    if (issues?.length) {
      for (const i of issues) form.setError(String(i.path[0]) as Path<T>, { type: "server", message: fieldMsg(String(i.path[0])) });
      return undefined;
    }
    // D3 per-field codes, when the service sends them
    if (fields && Object.keys(fields).length) {
      for (const f of Object.keys(fields)) form.setError(f as Path<T>, { type: "server", message: fieldMsg(f) });
      return undefined;
    }
    // Service-side INVALID_ARGUMENT carries the field as a "field: …" message prefix (e.g. "currentPassword: is incorrect").
    const field = error === "INVALID_ARGUMENT" && typeof err.body.message === "string" ? /^(\w+):/.exec(err.body.message)?.[1] : undefined;
    const mapped = (field && codes[`INVALID_ARGUMENT:${field}`]) || codes[error];
    if (!mapped && field) {
      form.setError(field as Path<T>, { type: "server", message: fieldMsg(field) });
      return undefined;
    }
    if (mapped) {
      const [field, key] = mapped;
      if (field === "root") return t(key);
      form.setError(field, { type: "server", message: t(key) });
      return undefined;
    }
    return t(errorKey(err));
  };

  return { fieldError, apiError };
}

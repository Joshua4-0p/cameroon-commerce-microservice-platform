"use client";

import type { AuthUser, AuthUserResponse, changePasswordSchema, Locale, loginSchema, registerSchema, z } from "@repo/contracts";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { Field, FormError, fieldAria, useFormErrors } from "@/components/form-field";
import { PhoneInput } from "@/components/phone-input";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isStaff } from "@/lib/admin-nav";
import { api, safeNext } from "@/lib/api";
import { lazyResolver, preloadSchemas } from "@/lib/lazy-schema";
import { setLocaleCookie } from "@/lib/locale";
import { cn } from "@/lib/utils";

/** After sign-in/up: the stored locale wins, then a full load so the server re-reads session + locale. */
function enter(user: AuthUser, next?: string) {
  setLocaleCookie(user.locale);
  window.location.assign(user.mustChangePassword ? "/change-password" : safeNext(next, isStaff(user.role) ? "/admin" : "/account"));
}

export function SignInForm({ next }: { next?: string }) {
  const t = useTranslations("auth");
  const tf = useTranslations("fields");
  const [mode, setMode] = useState<"phone" | "email">("phone");
  const [rootError, setRootError] = useState<string>();
  const form = useForm<z.input<typeof loginSchema>, unknown, z.output<typeof loginSchema>>({
    resolver: lazyResolver((c) => c.loginSchema),
    defaultValues: { identifier: "", password: "" },
  });
  const { fieldError, apiError } = useFormErrors(form);

  const onSubmit = form.handleSubmit(async (values) => {
    setRootError(undefined);
    try {
      enter((await api<AuthUserResponse>("/auth/login", { method: "POST", body: values })).user, next);
    } catch (e) {
      setRootError(apiError(e, { UNAUTHENTICATED: ["root", "invalidCredentials"], PERMISSION_DENIED: ["root", "deactivated"] }));
    }
  });

  const idError = fieldError("identifier");
  return (
    <form onSubmit={onSubmit} onFocus={() => void preloadSchemas()} noValidate className="flex flex-col gap-5">
      <div role="radiogroup" aria-label={t("signInWith")} className="grid grid-cols-2 rounded-full bg-muted p-1">
        {(["phone", "email"] as const).map((m) => (
          <button
            key={m}
            type="button"
            role="radio"
            aria-checked={mode === m}
            onClick={() => {
              setMode(m);
              form.resetField("identifier");
            }}
            className={cn(
              "h-9 rounded-full text-sm font-medium outline-none focus-visible:ring-[3px] focus-visible:ring-ring",
              mode === m && "bg-background shadow-sm",
            )}
          >
            {tf(m === "phone" ? "phone" : "email")}
          </button>
        ))}
      </div>
      {mode === "phone" ? (
        <Field id="identifier" label={tf("phone")} error={idError}>
          <Controller
            control={form.control}
            name="identifier"
            render={({ field }) => <PhoneInput {...fieldAria("identifier", idError)} value={field.value} onChange={field.onChange} onBlur={field.onBlur} />}
          />
        </Field>
      ) : (
        <Field id="identifier" label={tf("email")} error={idError}>
          <Input type="email" autoComplete="email" {...fieldAria("identifier", idError)} {...form.register("identifier")} />
        </Field>
      )}
      <PasswordField id="password" label={tf("password")} error={fieldError("password")} autoComplete="current-password" {...form.register("password")} />
      <FormError message={rootError} />
      <Button type="submit" size="lg" disabled={form.formState.isSubmitting}>
        {t("signInAction")}
      </Button>
      <p className="text-center text-sm">
        {t("noAccount")}{" "}
        <Link href={next ? `/sign-up?next=${encodeURIComponent(next)}` : "/sign-up"} className="text-brand-700 underline underline-offset-4">
          {t("signUpLink")}
        </Link>
      </p>
    </form>
  );
}

export function SignUpForm({ next }: { next?: string }) {
  const t = useTranslations("auth");
  const tf = useTranslations("fields");
  const locale = useLocale() as Locale;
  const [rootError, setRootError] = useState<string>();
  const form = useForm<z.input<typeof registerSchema>, unknown, z.output<typeof registerSchema>>({
    resolver: lazyResolver((c) => c.registerSchema),
    defaultValues: { fullName: "", phone: "", email: "", password: "", locale },
  });
  const { fieldError, apiError } = useFormErrors(form);

  const onSubmit = form.handleSubmit(async (values) => {
    setRootError(undefined);
    try {
      // The language the visitor is reading in becomes their stored locale (F01).
      enter((await api<AuthUserResponse>("/auth/register", { method: "POST", body: { ...values, locale } })).user, next);
    } catch (e) {
      setRootError(apiError(e, { ALREADY_EXISTS: ["phone", "alreadyExists"] }));
    }
  });

  const phoneError = fieldError("phone");
  return (
    <form onSubmit={onSubmit} onFocus={() => void preloadSchemas()} noValidate className="flex flex-col gap-5">
      <Field id="fullName" label={tf("fullName")} error={fieldError("fullName")}>
        <Input autoComplete="name" {...fieldAria("fullName", fieldError("fullName"))} {...form.register("fullName")} />
      </Field>
      <Field id="phone" label={tf("phone")} help={t("phoneHelp")} error={phoneError}>
        <Controller
          control={form.control}
          name="phone"
          render={({ field }) => <PhoneInput {...fieldAria("phone", phoneError, true)} value={field.value} onChange={field.onChange} onBlur={field.onBlur} />}
        />
      </Field>
      <Field id="email" label={tf("emailOptional")} help={t("emailHelp")} error={fieldError("email")}>
        <Input type="email" autoComplete="email" {...fieldAria("email", fieldError("email"), true)} {...form.register("email")} />
      </Field>
      {/* W4: not "password": Next keeps the sign-in page mounted (hidden) after navigating here, and its label for="password"
          then named this field too ("Mot de passe Mot de passe") */}
      <PasswordField
        id="new-password"
        label={tf("password")}
        help={t("passwordHelp")}
        error={fieldError("password")}
        autoComplete="new-password"
        {...form.register("password")}
      />
      <FormError message={rootError} />
      <Button type="submit" size="lg" disabled={form.formState.isSubmitting}>
        {t("signUpAction")}
      </Button>
      <p className="text-center text-sm">
        {t("haveAccount")}{" "}
        <Link href={next ? `/sign-in?next=${encodeURIComponent(next)}` : "/sign-in"} className="text-brand-700 underline underline-offset-4">
          {t("signInLink")}
        </Link>
      </p>
    </form>
  );
}

export function ChangePasswordForm({ staff }: { staff: boolean }) {
  const t = useTranslations("auth");
  const tf = useTranslations("fields");
  const [rootError, setRootError] = useState<string>();
  const form = useForm<z.input<typeof changePasswordSchema>, unknown, z.output<typeof changePasswordSchema>>({
    resolver: lazyResolver((c) => c.changePasswordSchema),
    defaultValues: { currentPassword: "", newPassword: "" },
  });
  const { fieldError, apiError } = useFormErrors(form);

  const onSubmit = form.handleSubmit(async (values) => {
    setRootError(undefined);
    try {
      await api<AuthUserResponse>("/auth/change-password", { method: "POST", body: values });
      window.location.assign(staff ? "/admin" : "/account");
    } catch (e) {
      setRootError(
        apiError(e, {
          "INVALID_ARGUMENT:currentPassword": ["currentPassword", "wrongPassword"],
          "INVALID_ARGUMENT:newPassword": ["newPassword", "samePassword"],
        }),
      );
    }
  });

  return (
    <form onSubmit={onSubmit} onFocus={() => void preloadSchemas()} noValidate className="flex flex-col gap-5">
      <PasswordField
        id="currentPassword"
        label={tf("currentPassword")}
        error={fieldError("currentPassword")}
        autoComplete="current-password"
        {...form.register("currentPassword")}
      />
      <PasswordField
        id="newPassword"
        label={tf("newPassword")}
        help={t("passwordHelp")}
        error={fieldError("newPassword")}
        autoComplete="new-password"
        {...form.register("newPassword")}
      />
      <FormError message={rootError} />
      <Button type="submit" size="lg" disabled={form.formState.isSubmitting}>
        {t("changePasswordAction")}
      </Button>
    </form>
  );
}

function PasswordField({
  id,
  label,
  help,
  error,
  ...props
}: React.ComponentProps<"input"> & { id: string; label: string; help?: string; error?: string }) {
  return (
    <Field id={id} label={label} help={help} error={error}>
      <Input type="password" {...fieldAria(id, error, !!help)} {...props} />
    </Field>
  );
}

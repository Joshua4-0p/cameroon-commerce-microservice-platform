"use client";

// zod-free entry: this component is on every page
import { LOCALES, type Locale } from "@repo/contracts/constants";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useTransition } from "react";
import { useUser } from "@/components/session-provider";
import { api } from "@/lib/api";
import { setLocaleCookie } from "@/lib/locale";
import { cn } from "@/lib/utils";

/** Sets the NEXT_LOCALE cookie and, when signed in, saves the choice on the profile (F01), then re-renders. */
export function useSwitchLocale() {
  const router = useRouter();
  const user = useUser();
  const [pending, start] = useTransition();
  const switchTo = (locale: Locale) =>
    start(async () => {
      setLocaleCookie(locale);
      if (user) await api("/auth/me", { method: "PATCH", body: { locale } }).catch(() => undefined);
      router.refresh();
    });
  return { switchTo, pending };
}

/** FR | EN toggle for the storefront header and footer. */
export function LocaleSwitcher({ className, dark = false }: { className?: string; dark?: boolean }) {
  const t = useTranslations("locale");
  const current = useLocale();
  const { switchTo, pending } = useSwitchLocale();
  return (
    <div role="group" aria-label={t("label")} className={cn("flex items-center gap-1 text-sm", className)}>
      {LOCALES.map((l) => (
        <button
          key={l}
          type="button"
          lang={l}
          aria-pressed={current === l}
          disabled={pending}
          onClick={() => current !== l && switchTo(l)}
          title={t(l)}
          className={cn(
            "rounded-full px-2 py-1 font-medium uppercase outline-none focus-visible:ring-[3px] focus-visible:ring-ring",
            current === l ? (dark ? "bg-white text-black" : "bg-black text-white") : dark ? "text-white hover:bg-white/10" : "hover:bg-muted",
          )}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

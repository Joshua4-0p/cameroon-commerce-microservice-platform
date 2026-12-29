import type { Metadata } from "next";
import { ChevronRight, KeyRound, MapPin, MessageCircle, Package } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { SignOutButton } from "@/components/sign-out-button";
import { Card } from "@/components/ui/card";
import { formatPhone, phoneDigits } from "@/lib/phone";
import { getSession } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("account"))("title") };
}

export default async function AccountPage() {
  const [t, { user }] = await Promise.all([getTranslations(), getSession()]);
  if (!user) return null; // the layout already handled signed-out visitors
  return (
    <div className="flex max-w-2xl flex-col gap-8">
      <h1 className="text-[28px] md:text-[40px]">{t("account.title")}</h1>
      <Card>
        <dl className="grid gap-4 sm:grid-cols-[160px_1fr]">
          <dt className="text-muted-foreground">{t("fields.fullName")}</dt>
          <dd>{user.fullName}</dd>
          <dt className="text-muted-foreground">{t("fields.phone")}</dt>
          <dd className="tabular-nums">+237 {formatPhone(phoneDigits(user.phone))}</dd>
          <dt className="text-muted-foreground">{t("fields.email")}</dt>
          <dd>{user.email ?? "—"}</dd>
          <dt className="text-muted-foreground">{t("locale.label")}</dt>
          <dd>{t(`locale.${user.locale}`)}</dd>
        </dl>
      </Card>
      <ul className="flex flex-col gap-3">
        {[
          { href: "/account/orders" as const, Icon: Package, title: t("orders.title"), text: t("orders.summary") },
          { href: "/account/addresses" as const, Icon: MapPin, title: t("addresses.title"), text: t("addresses.summary") },
          { href: "/account/messages" as const, Icon: MessageCircle, title: t("chat.myMessages"), text: t("chat.summary") },
          { href: "/change-password" as const, Icon: KeyRound, title: t("auth.changePasswordTitle"), text: t("account.passwordSummary") },
        ].map(({ href, Icon, title, text }) => (
          <li key={href}>
            <Link
              href={href}
              className="flex items-center gap-4 rounded-xl border border-border p-5 outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring [&_svg]:size-5"
            >
              <Icon aria-hidden strokeWidth={1.5} className="shrink-0" />
              <span className="flex-1">
                <span className="block font-medium">{title}</span>
                <span className="block text-sm text-muted-foreground">{text}</span>
              </span>
              <ChevronRight aria-hidden strokeWidth={1.5} className="shrink-0" />
            </Link>
          </li>
        ))}
      </ul>
      <div>
        <SignOutButton />
      </div>
    </div>
  );
}

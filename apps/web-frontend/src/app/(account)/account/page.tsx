import { getTranslations } from "next-intl/server";
import { SignOutButton } from "@/components/sign-out-button";
import { Card } from "@/components/ui/card";
import { getSession } from "@/lib/session";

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
          <dd>{user.phone}</dd>
          <dt className="text-muted-foreground">{t("fields.email")}</dt>
          <dd>{user.email ?? "—"}</dd>
          <dt className="text-muted-foreground">{t("locale.label")}</dt>
          <dd>{t(`locale.${user.locale}`)}</dd>
        </dl>
      </Card>
      <div>
        <SignOutButton />
      </div>
    </div>
  );
}

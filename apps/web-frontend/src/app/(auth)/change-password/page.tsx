import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ChangePasswordForm } from "@/components/auth-forms";
import { SessionPending } from "@/components/session-pending";
import { Card } from "@/components/ui/card";
import { isStaff } from "@/lib/admin-nav";
import { getSession } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("auth"))("changePasswordTitle") };
}

// Invited staff land here with a temporary password (PASSWORD_CHANGE_REQUIRED); anyone signed in may use it.
export default async function ChangePasswordPage() {
  const [t, { user, canRefresh }] = await Promise.all([getTranslations("auth"), getSession()]);
  if (!user) {
    if (canRefresh) return <SessionPending />;
    redirect("/sign-in?next=/change-password");
  }
  return (
    <Card className="gap-6 p-6 md:p-8">
      <div>
        <h1 className="text-[28px]">{t(user.mustChangePassword ? "forcedChangeTitle" : "changePasswordTitle")}</h1>
        {user.mustChangePassword && <p className="mt-2 text-sm text-muted-foreground">{t("forcedChangeIntro")}</p>}
      </div>
      <ChangePasswordForm staff={isStaff(user.role)} />
    </Card>
  );
}

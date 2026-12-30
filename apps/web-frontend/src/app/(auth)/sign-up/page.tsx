import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SignUpForm } from "@/components/auth-forms";
import { Card } from "@/components/ui/card";
import { isStaff } from "@/lib/admin-nav";
import { safeNext } from "@/lib/api";
import { getSession } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("auth"))("signUpTitle") };
}

export default async function SignUpPage({ searchParams }: PageProps<"/sign-up">) {
  const [t, { user }, { next }] = await Promise.all([getTranslations("auth"), getSession(), searchParams]);
  const nextPath = typeof next === "string" ? safeNext(next) : undefined;
  if (user) redirect(nextPath ?? (isStaff(user.role) ? "/admin" : "/account")); // as auth-forms does after signing in
  return (
    <Card className="gap-6 p-6 md:p-8">
      <div>
        <h1 className="text-[28px]">{t("signUpTitle")}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t("signUpIntro")}</p>
      </div>
      <SignUpForm next={nextPath} />
    </Card>
  );
}

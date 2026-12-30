import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { SignInForm } from "@/components/auth-forms";
import { Card } from "@/components/ui/card";
import { isStaff } from "@/lib/admin-nav";
import { safeNext } from "@/lib/api";
import { getSession } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("auth"))("signInTitle") };
}

export default async function SignInPage({ searchParams }: PageProps<"/sign-in">) {
  const [t, { user }, { next }] = await Promise.all([getTranslations("auth"), getSession(), searchParams]);
  const nextPath = typeof next === "string" ? safeNext(next) : undefined;
  if (user) redirect(nextPath ?? (isStaff(user.role) ? "/admin" : "/account")); // as auth-forms does after signing in
  return (
    <Card className="gap-6 p-6 md:p-8">
      <h1 className="text-[28px]">{t("signInTitle")}</h1>
      <SignInForm next={nextPath} />
    </Card>
  );
}

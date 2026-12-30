import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { forbidden } from "next/navigation";
import { ImportWizard } from "@/components/admin/import-wizard";
import { canOpen } from "@/lib/admin-nav";
import { getSession } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("adminImports"))("title") };
}

// Books > Import: the bulk import wizard + recent imports, ADMIN + INVENTORY_MANAGER (the gateway enforces the same rule).
export default async function ImportsPage() {
  const { user } = await getSession();
  if (!user || !canOpen(user.role, "/admin/imports")) forbidden();
  return <ImportWizard />;
}

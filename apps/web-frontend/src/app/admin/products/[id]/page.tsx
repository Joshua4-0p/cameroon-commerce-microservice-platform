import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { forbidden } from "next/navigation";
import { BookEditor } from "@/components/admin/book-editor";
import { canOpen } from "@/lib/admin-nav";
import { getSession } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("adminBooks"))("editTitle") };
}

// Edit book (§11.6 details shape); the client loads it through the gateway (inactive editions included).
export default async function EditBookPage({ params }: PageProps<"/admin/products/[id]">) {
  const [{ id }, { user }] = await Promise.all([params, getSession()]);
  if (!user || !canOpen(user.role, "/admin/products")) forbidden();
  return <BookEditor id={id} />;
}

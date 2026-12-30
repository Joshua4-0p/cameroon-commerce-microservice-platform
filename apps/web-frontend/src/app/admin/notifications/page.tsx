import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { forbidden } from "next/navigation";
import { NotificationCentre } from "@/components/admin/notification-centre";
import { canOpen } from "@/lib/admin-nav";
import { getSession } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("notifications"))("title") };
}

// Notifications (S6, F13), every staff role; each sees only their own (the gateway answers with the caller's).
export default async function NotificationsPage() {
  const { user } = await getSession();
  if (!user || !canOpen(user.role, "/admin/notifications")) forbidden();
  return <NotificationCentre />;
}

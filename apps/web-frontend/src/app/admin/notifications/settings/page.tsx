import { forbidden } from "next/navigation";
import { EmailSettings } from "@/components/admin/notification-centre";
import { canOpen, isStaff } from "@/lib/admin-nav";
import { getSession } from "@/lib/session";

// Notifications > email preferences (F17 admin channel), per staff member, for the topics their role receives.
export default async function NotificationSettingsPage() {
  const { user } = await getSession();
  if (!user || !isStaff(user.role) || !canOpen(user.role, "/admin/notifications")) forbidden();
  return <EmailSettings role={user.role} email={user.email} />;
}

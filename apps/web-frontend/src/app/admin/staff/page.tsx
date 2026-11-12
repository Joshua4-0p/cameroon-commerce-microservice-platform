import { forbidden } from "next/navigation";
import { StaffManager } from "@/components/admin/staff-manager";
import { getSession } from "@/lib/session";

// Settings > Staff (G6), ADMIN only (the gateway enforces the same rule on /api/admin/staff).
export default async function StaffPage() {
  const { user } = await getSession();
  if (user?.role !== "ADMIN") forbidden();
  return <StaffManager currentUserId={user.id} />;
}

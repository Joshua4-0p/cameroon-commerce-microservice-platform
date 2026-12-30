import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { forbidden } from "next/navigation";
import { CustomerList } from "@/components/admin/customer-list";
import { canOpen } from "@/lib/admin-nav";
import { parseCustomerFilters } from "@/lib/admin-orders";
import { getSession } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("adminCustomers"))("title") };
}

// Customers (§11.6 index shape, F33), ADMIN + SUPPORT_AGENT (personal data). Tab, search, sort and page are in the URL.
export default async function CustomersPage({ searchParams }: PageProps<"/admin/customers">) {
  const [{ user }, sp] = await Promise.all([getSession(), searchParams]);
  if (!user || !canOpen(user.role, "/admin/customers")) forbidden();
  const initial = parseCustomerFilters(sp);
  return <CustomerList key={JSON.stringify(initial)} initial={initial} />;
}

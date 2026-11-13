import { forbidden } from "next/navigation";
import { BookEditor } from "@/components/admin/book-editor";
import { canOpen } from "@/lib/admin-nav";
import { getSession } from "@/lib/session";

// Add book (§11.6 details shape): saving creates the book, then opens its edit page.
export default async function NewBookPage() {
  const { user } = await getSession();
  if (!user || !canOpen(user.role, "/admin/products")) forbidden();
  return <BookEditor />;
}

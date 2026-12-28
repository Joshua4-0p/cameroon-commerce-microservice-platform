import Link from "next/link";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { STORE_NAME } from "@/lib/brand";

// Kept out of search results (robots.txt disallows these paths too).
export const metadata = { robots: { index: false, follow: false } };

// Focused layout (logo only, no menu), like checkout (§11.5). FR/EN stays reachable so people sign up in their language.
export default function AuthLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex flex-1 flex-col items-center bg-muted px-4 py-10 md:py-14">
      <div className="mb-8 flex w-full max-w-md items-center justify-between">
        <Link href="/" className="rounded-sm text-2xl tracking-tight outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
          {STORE_NAME}
        </Link>
        <LocaleSwitcher />
      </div>
      <main className="w-full max-w-md">{children}</main>
    </div>
  );
}

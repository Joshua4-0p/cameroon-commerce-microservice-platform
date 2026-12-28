import { ShoppingBag } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { SessionPending } from "@/components/session-pending";
import { STORE_NAME } from "@/lib/brand";
import { requireUser } from "@/lib/session";

// Kept out of search results (robots.txt disallows these paths too).
export const metadata = { robots: { index: false, follow: false } };

// §11.5 checkout: focused layout (logo only, no menu), as Shopify does; the bag goes back to the cart. Signed in only:
// proxy.ts and requireUser send guests to sign-in with ?next=/checkout (the guest cart merges on sign-in).
// Signed-in only: entering this section waits for the session check (requireUser may redirect), so it may block.
export const instant = false;

export default async function CheckoutLayout({ children }: LayoutProps<"/">) {
  const [user, t] = await Promise.all([requireUser("/checkout"), getTranslations("checkout")]);
  return (
    <div className="flex flex-1 flex-col">
      <header className="border-b border-border">
        <div className="mx-auto flex h-16 max-w-[1100px] items-center justify-between gap-4 px-4 md:h-20 md:px-8">
          <Link href="/" className="rounded-sm text-xl tracking-tight outline-none focus-visible:ring-[3px] focus-visible:ring-ring md:text-2xl">
            {STORE_NAME}
          </Link>
          <div className="flex items-center gap-2">
            <LocaleSwitcher />
            <Link
              href="/cart"
              aria-label={t("backToCart")}
              className="inline-flex size-11 items-center justify-center rounded-full outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring [&_svg]:size-6"
            >
              <ShoppingBag strokeWidth={1.5} />
            </Link>
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-[1100px] flex-1 px-4 py-8 md:px-8 md:py-12">{user ? children : <SessionPending />}</main>
    </div>
  );
}

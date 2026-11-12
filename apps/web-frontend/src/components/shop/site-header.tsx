"use client";

import { Menu, Search, ShoppingBag, User } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { useUser } from "@/components/session-provider";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { STORE_NAME } from "@/lib/brand";
import { cn } from "@/lib/utils";

export interface MenuCategory {
  name: string;
  slug: string;
}

const iconBtn =
  "relative inline-flex size-11 items-center justify-center rounded-full outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring [&_svg]:size-6";

/** §11.4 header: logo, pill search, FR/EN, account, cart; category row; compact sticky row once scrolled past. */
export function SiteHeader({ categories }: { categories: MenuCategory[] }) {
  const ref = useRef<HTMLElement>(null);
  const [compact, setCompact] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setCompact(!e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, []);

  return (
    <>
      <header ref={ref} className="border-b border-border bg-background">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center gap-2 px-4 md:h-20 md:gap-6 md:px-8">
          <MenuDrawer categories={categories} className="md:hidden" />
          <Logo />
          <SearchBox className="hidden flex-1 md:flex" />
          <Icons className="ml-auto md:ml-0" />
        </div>
        <div className="px-4 pb-3 md:hidden">
          <SearchBox />
        </div>
        <CategoryNav categories={categories} />
      </header>

      {/* Compact sticky row (menu, logo, search, icons). inert while hidden so it is not in the tab order. */}
      <div
        inert={!compact}
        className={cn(
          "fixed inset-x-0 top-0 z-40 border-b border-border bg-background transition-transform duration-200 ease-out",
          compact ? "translate-y-0" : "-translate-y-full",
        )}
      >
        <div className="mx-auto flex h-14 max-w-[1440px] items-center gap-2 px-4 md:gap-6 md:px-8">
          <MenuDrawer categories={categories} />
          <Logo />
          <SearchBox className="hidden flex-1 md:flex" />
          <Icons className="ml-auto md:ml-0" />
        </div>
      </div>
    </>
  );
}

function Logo() {
  return (
    <Link href="/" className="shrink-0 rounded-sm text-xl tracking-tight outline-none focus-visible:ring-[3px] focus-visible:ring-ring md:text-2xl">
      {STORE_NAME}
    </Link>
  );
}

// Search arrives in Phase 2 (suggestions in Phase 13); the field is here so the layout is final.
function SearchBox({ className }: { className?: string }) {
  const t = useTranslations("header");
  return (
    <form role="search" onSubmit={(e) => e.preventDefault()} className={cn("relative mx-auto w-full max-w-2xl", className)}>
      <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-muted-foreground" strokeWidth={1.5} aria-hidden />
      <input
        type="search"
        aria-label={t("search")}
        placeholder={t("searchPlaceholder")}
        className="h-11 w-full rounded-full border border-input bg-muted pr-4 pl-11 text-base outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40"
      />
    </form>
  );
}

function Icons({ className }: { className?: string }) {
  const t = useTranslations("header");
  const user = useUser();
  return (
    <div className={cn("flex items-center gap-1", className)}>
      <LocaleSwitcher className="mr-1" />
      <Link href={user ? "/account" : "/sign-in"} aria-label={user ? t("account") : t("signIn")} className={iconBtn}>
        <User strokeWidth={1.5} />
      </Link>
      <Link prefetch={false} href="/cart" aria-label={t("cart", { count: 0 })} className={iconBtn}>
        <ShoppingBag strokeWidth={1.5} />
        <span className="absolute top-1 right-1 flex size-5 items-center justify-center rounded-full bg-brand-500 text-xs font-medium text-black">
          0
        </span>
      </Link>
    </div>
  );
}

function CategoryNav({ categories }: { categories: MenuCategory[] }) {
  const t = useTranslations("header");
  return (
    <nav aria-label={t("categories")} className="hidden md:block">
      <ul className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-center gap-x-8 gap-y-2 px-8 pb-4 text-[15px]">
        {categories.slice(0, 8).map((c) => (
          <li key={c.slug}>
            <Link prefetch={false} href={`/c/${c.slug}`} className="underline-offset-4 outline-none hover:underline focus-visible:underline">
              {c.name}
            </Link>
          </li>
        ))}
        <li>
          <Link prefetch={false} href="/sales" className="font-medium text-brand-700 underline-offset-4 outline-none hover:underline focus-visible:underline">
            {t("deals")}
          </Link>
        </li>
      </ul>
    </nav>
  );
}

function MenuDrawer({ categories, className }: { categories: MenuCategory[]; className?: string }) {
  const t = useTranslations("header");
  const [open, setOpen] = useState(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger aria-label={t("menu")} className={cn(iconBtn, className)}>
        <Menu strokeWidth={1.5} />
      </SheetTrigger>
      <SheetContent title={t("categories")} closeLabel={t("close")}>
        {/* any link click closes the drawer (it lives in the layout, so navigation alone would not) */}
        <nav aria-label={t("categories")} onClick={(e) => (e.target as HTMLElement).closest("a") && setOpen(false)}>
          <ul className="flex flex-col gap-1">
            {categories.map((c) => (
              <li key={c.slug}>
                <Link prefetch={false} href={`/c/${c.slug}`} className="block rounded-md px-2 py-2 outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring">
                  {c.name}
                </Link>
              </li>
            ))}
            {categories.length === 0 && <li className="px-2 py-2 text-muted-foreground">{t("noCategories")}</li>}
            <li>
              <Link prefetch={false} href="/sales" className="block rounded-md px-2 py-2 font-medium text-brand-700 outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring">
                {t("deals")}
              </Link>
            </li>
          </ul>
        </nav>
      </SheetContent>
    </Sheet>
  );
}

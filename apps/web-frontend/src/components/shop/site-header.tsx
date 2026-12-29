"use client";

import { ChevronDown, Menu, Search, ShoppingBag, User } from "lucide-react";
import Form from "next/form";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { useUser } from "@/components/session-provider";
import { Sheet, SheetContent, SheetTrigger } from "@/components/ui/sheet";
import { STORE_NAME } from "@/lib/brand";
import { cartStore } from "@/lib/cart";
import { useCart } from "@/lib/use-cart";
import { cn } from "@/lib/utils";

// The drawer's content loads on first open (U1: the header is on every page).
const CartDrawerBody = lazy(() => import("@/components/shop/cart-lines").then((m) => ({ default: m.CartDrawerBody })));

export interface MenuCategory {
  name: string;
  slug: string;
  children: { name: string; slug: string }[];
}

/** §11.8: the header shows the first 8 top-level categories; "All categories" lists everything. */
const MENU_COUNT = 8;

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
          {/* the category row needs 1280 px; below that the menu drawer lists them (B-M9) */}
          <MenuDrawer categories={categories} className="xl:hidden" />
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
      <CartDrawer />
    </>
  );
}

/** §11.4 cart: slide-in drawer from the right (Wonder). Opened by the cart icon and by "Add to cart". */
function CartDrawer() {
  const t = useTranslations("cart");
  const { open, cart } = useCart();
  return (
    <Sheet open={open} onOpenChange={cartStore.setOpen}>
      <SheetContent side="right" title={t("drawerTitle", { count: cart.itemCount })} closeLabel={t("close")} className="w-[420px] max-w-[92vw]">
        {open && (
          <Suspense fallback={<p role="status" className="text-muted-foreground">{t("loading")}</p>}>
            <CartDrawerBody />
          </Suspense>
        )}
      </SheetContent>
    </Sheet>
  );
}

function Logo() {
  return (
    <Link href="/" className="shrink-0 rounded-sm text-xl tracking-tight outline-none focus-visible:ring-[3px] focus-visible:ring-ring md:text-2xl">
      {STORE_NAME}
    </Link>
  );
}

// Submits to /search?q= (live suggestions arrive in Phase 13).
function SearchBox({ className }: { className?: string }) {
  const t = useTranslations("header");
  return (
    <Form action="/search" role="search" className={cn("relative mx-auto w-full max-w-2xl", className)}>
      <Search className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-muted-foreground" strokeWidth={1.5} aria-hidden />
      <input
        type="search"
        name="q"
        required
        maxLength={200}
        aria-label={t("search")}
        placeholder={t("searchPlaceholder")}
        className="h-11 w-full rounded-full border border-input bg-muted pr-4 pl-11 text-base outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40"
      />
    </Form>
  );
}

function Icons({ className }: { className?: string }) {
  const t = useTranslations("header");
  const user = useUser();
  const { cart, status } = useCart();
  return (
    <div className={cn("flex items-center gap-1", className)}>
      <LocaleSwitcher className="mr-1" />
      <Link href={user ? "/account" : "/sign-in"} aria-label={user ? t("account") : t("signIn")} className={iconBtn}>
        <User strokeWidth={1.5} />
      </Link>
      {/* A link without JS; opens the drawer with it */}
      <Link
        prefetch={false}
        href="/cart"
        aria-label={t("cart", { count: cart.itemCount })}
        className={iconBtn}
        onClick={(e) => {
          e.preventDefault();
          cartStore.setOpen(true);
        }}
      >
        <ShoppingBag strokeWidth={1.5} />
        {status === "ready" && cart.itemCount > 0 && (
          <span className="absolute top-1 right-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-brand-500 px-1 text-xs font-medium text-black tabular-nums">
            {cart.itemCount > 99 ? "99+" : cart.itemCount}
          </span>
        )}
      </Link>
    </div>
  );
}

const navLink = "underline-offset-4 outline-none hover:underline focus-visible:underline";

function CategoryNav({ categories }: { categories: MenuCategory[] }) {
  const t = useTranslations("header");
  // Keyboard: a panel opens only from its disclosure button, so Tab does not walk every sub-category (B-M10).
  // A closed panel is visibility:hidden, which keeps its links out of the tab order; hover still opens it for the pointer.
  const [open, setOpen] = useState<string | null>(null);
  return (
    // blur after a click so a keyboard-opened panel closes once the page changes (the header persists)
    <nav
      aria-label={t("categories")}
      className="relative hidden xl:block"
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest("a");
        if (!a) return;
        a.blur();
        setOpen(null);
      }}
    >
      <ul className="mx-auto flex max-w-[1440px] items-center justify-center gap-x-5 px-8 text-sm whitespace-nowrap">
        {/* 14 px; the chevron (a 16 px disclosure button in the 20 px gap) shows only on keyboard focus.
            The 8 categories + Deals fit one row from 1280 px, "All categories" from 1440 px (in French too) */}
        {categories.slice(0, MENU_COUNT).map((c) => (
          <li
            key={c.slug}
            className="group pb-4"
            onKeyDown={(e) => {
              if (e.key !== "Escape" || open !== c.slug) return;
              setOpen(null);
              e.currentTarget.querySelector<HTMLElement>("[aria-expanded]")?.focus();
            }}
            onBlur={(e) => {
              if (open === c.slug && !e.currentTarget.contains(e.relatedTarget)) setOpen(null);
            }}
          >
            <span className="relative">
              <Link href={`/c/${c.slug}`} className={navLink}>
                {c.name}
              </Link>
              {c.children.length > 0 && (
                <button
                  type="button"
                  aria-expanded={open === c.slug}
                  aria-controls={`menu-${c.slug}`}
                  aria-label={t("subMenu", { name: c.name })}
                  onClick={() => setOpen(open === c.slug ? null : c.slug)}
                  className="sr-only focus-visible:not-sr-only focus-visible:absolute focus-visible:top-1/2 focus-visible:-right-[18px] focus-visible:inline-flex focus-visible:size-4 focus-visible:-translate-y-1/2 focus-visible:items-center focus-visible:justify-center focus-visible:rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <ChevronDown aria-hidden strokeWidth={1.5} className={cn("size-3.5 transition-transform", open === c.slug && "rotate-180")} />
                </button>
              )}
            </span>
            {c.children.length > 0 && (
              <div
                id={`menu-${c.slug}`}
                className={cn(
                  "absolute inset-x-0 top-full z-30 border-y border-border bg-background whitespace-normal shadow-lg transition-opacity duration-150",
                  open === c.slug ? "visible opacity-100" : "invisible opacity-0 group-hover:visible group-hover:opacity-100",
                )}
              >
                <div className="mx-auto max-w-[1440px] px-8 py-8">
                  <p className="mb-4 text-xl tracking-tight">{c.name}</p>
                  <ul className="grid grid-cols-4 gap-x-8 gap-y-3">
                    {c.children.map((s) => (
                      <li key={s.slug}>
                        <Link href={`/c/${s.slug}`} className={navLink}>
                          {s.name}
                        </Link>
                      </li>
                    ))}
                    <li>
                      <Link href={`/c/${c.slug}`} className="font-medium underline underline-offset-4 outline-none hover:text-brand-700 focus-visible:ring-[3px] focus-visible:ring-ring">
                        {t("allIn", { name: c.name })}
                      </Link>
                    </li>
                  </ul>
                </div>
              </div>
            )}
          </li>
        ))}
        <li className="hidden pb-4 min-[1440px]:block">
          <Link href="/categories" className={navLink}>
            {t("allCategories")}
          </Link>
        </li>
        <li className="pb-4">
          <Link href="/sales" className={cn("font-medium text-brand-700", navLink)}>
            {t("deals")}
          </Link>
        </li>
      </ul>
    </nav>
  );
}

const drawerLink = "block rounded-md px-2 py-2 outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring";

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
                <details className="group">
                  <summary className="flex cursor-pointer list-none items-center justify-between rounded-md px-2 py-2 outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring">
                    {c.name}
                    <ChevronDown aria-hidden strokeWidth={1.5} className="size-4 transition-transform group-open:rotate-180" />
                  </summary>
                  <ul className="mb-2 ml-3 flex flex-col border-l border-border pl-3 text-[15px]">
                    <li>
                      <Link href={`/c/${c.slug}`} className={drawerLink}>
                        {t("allIn", { name: c.name })}
                      </Link>
                    </li>
                    {c.children.map((s) => (
                      <li key={s.slug}>
                        <Link href={`/c/${s.slug}`} className={drawerLink}>
                          {s.name}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </details>
              </li>
            ))}
            <li>
              <Link href="/categories" className={drawerLink}>
                {t("allCategories")}
              </Link>
            </li>
            {categories.length === 0 && <li className="px-2 py-2 text-muted-foreground">{t("noCategories")}</li>}
            <li>
              <Link href="/sales" className="block rounded-md px-2 py-2 font-medium text-brand-700 outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring">
                {t("deals")}
              </Link>
            </li>
          </ul>
        </nav>
      </SheetContent>
    </Sheet>
  );
}

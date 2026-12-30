"use client";

import type { ChatConversationPage, TodoCounts } from "@repo/contracts";
import { isChatStaff, LOCALES } from "@repo/contracts/constants"; // zod-free entry: keeps zod out of client bundles
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, KeyRound, LogOut, Menu, Search } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { useSwitchLocale } from "@/components/locale-switcher";
import { useUser } from "@/components/session-provider";
import { NotificationBell } from "@/components/admin/notification-bell";
import { DeferredMenu } from "@/components/ui/deferred-menu";
import { Toaster } from "@/components/admin/toast";
import { searchTarget, TODO_KEY } from "@/lib/admin-orders";
import { type NavItem, navFor } from "@/lib/admin-nav";
import { api, signOut } from "@/lib/api";
import { CHAT_KEYS } from "@/lib/chat";
import { STORE_NAME } from "@/lib/brand";
import { cn } from "@/lib/utils";

const focus = "outline-none focus-visible:ring-[3px] focus-visible:ring-ring";

type DrawerProps = { open: boolean; onOpenChange: (open: boolean) => void; title: string; closeLabel: string; children: React.ReactNode };
// The menu drawer (below lg) is Radix Dialog: fetched on the first tap on the menu button, not with every admin page (U1).
const NavDrawer = lazy(() =>
  import("@/components/ui/sheet").then(({ Sheet, SheetContent }) => ({
    default: ({ open, onOpenChange, children, ...p }: DrawerProps) => (
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent {...p} className="w-60 p-0 pt-4 [&>div:first-child]:px-4">
          {children}
        </SheetContent>
      </Sheet>
    ),
  })),
);

/**
 * §11.6 shell: white 240 px sidebar (icon rail on tablet, drawer below lg), top bar with search (`/`),
 * notification bell and user menu. Page content: white cards on neutral-50, 14 px base text.
 */
export function AdminShell({ children }: { children: React.ReactNode }) {
  const t = useTranslations("admin");
  const tc = useTranslations("common");
  const user = useUser();
  const pathname = usePathname();
  const [drawer, setDrawer] = useState<boolean | null>(null); // null: never opened, not loaded
  const items = user ? navFor(user.role) : [];

  return (
    <div className="flex flex-1 bg-muted text-sm print:bg-background">
      <a href="#content" className="sr-only rounded-full border border-border bg-background px-4 py-2 text-sm text-foreground shadow-md outline-none focus:not-sr-only focus:fixed focus:px-4 focus:py-2 focus:top-2 focus:left-2 focus:z-[60] focus-visible:ring-[3px] focus-visible:ring-ring">
        {tc("skipToContent")}
      </a>
      {/* tablet: icon rail; desktop: full sidebar */}
      <aside className="sticky top-0 hidden print:hidden! h-dvh shrink-0 flex-col overflow-y-auto border-r border-border bg-background md:flex md:w-16 lg:w-60">
        <Link href="/admin" className={cn("flex h-14 items-center px-4 text-lg tracking-tight", focus)}>
          <span className="md:max-lg:sr-only">{STORE_NAME}</span>
          <span className="hidden md:max-lg:inline" aria-hidden>
            {STORE_NAME.charAt(0)}
          </span>
        </Link>
        <SidebarNav items={items} pathname={pathname} label={t("nav")} rail />
      </aside>

      {drawer !== null && (
        <Suspense fallback={null}>
          <NavDrawer open={drawer} onOpenChange={setDrawer} title={STORE_NAME} closeLabel={t("closeMenu")}>
            <div onClick={(e) => (e.target as HTMLElement).closest("a") && setDrawer(false)}>
              <SidebarNav items={items} pathname={pathname} label={t("nav")} />
            </div>
          </NavDrawer>
        </Suspense>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar onMenu={() => setDrawer(true)} />
        <main id="content" tabIndex={-1} className="flex-1 p-4 outline-none md:p-8 print:p-0">{children}</main>
      </div>
      <Toaster />
    </div>
  );
}

function isActive(href: string, pathname: string) {
  return href === "/admin" ? pathname === "/admin" : pathname === href || pathname.startsWith(`${href}/`);
}

/** §11.6: the Messages item's badge = unassigned chats (refreshed live by the inbox, else on navigation / focus). */
function useUnassignedChats(): number {
  const user = useUser();
  const q = useQuery({
    queryKey: CHAT_KEYS.unassigned,
    queryFn: () => api<ChatConversationPage>("/admin/conversations?view=unassigned&pageSize=1").then((p) => p.total),
    enabled: !!user && isChatStaff(user.role),
  });
  return q.data ?? 0;
}

/** §11.6: the Orders item's badge = orders to ship (paid or being prepared). */
function useOrdersToShip(): number {
  const user = useUser();
  const q = useQuery({ queryKey: TODO_KEY, queryFn: () => api<TodoCounts>("/admin/todo"), enabled: !!user });
  return q.data?.ordersToShip ?? 0;
}

function SidebarNav({ items, pathname, label, rail = false }: { items: NavItem[]; pathname: string; label: string; rail?: boolean }) {
  const t = useTranslations("adminNav");
  const unassigned = useUnassignedChats();
  const toShip = useOrdersToShip();
  const badges: Record<string, string | undefined> = {
    messages: unassigned > 0 ? t("unassignedChats", { count: unassigned }) : undefined,
    orders: toShip > 0 ? t("ordersToShip", { count: toShip }) : undefined,
  };
  const counts: Record<string, number> = { messages: unassigned, orders: toShip };
  const row = (active: boolean) =>
    cn(
      "relative flex h-10 items-center gap-3 rounded-md px-3 hover:bg-muted",
      focus,
      active && "bg-muted font-medium before:absolute before:inset-y-1 before:left-0 before:w-[3px] before:rounded-full before:bg-brand-500",
    );
  return (
    <nav aria-label={label} className="flex-1 p-2">
      <ul className="flex flex-col gap-0.5">
        {items.map((item) => {
          const Icon = item.icon;
          const groupActive = isActive(item.href, pathname) || !!item.children?.some((c) => isActive(c.href, pathname));
          return (
            <li key={item.key}>
              <Link
                href={item.href}
                aria-current={!item.children && isActive(item.href, pathname) ? "page" : undefined}
                title={rail ? t(item.key) : undefined}
                className={cn(row(!item.children && groupActive), rail && "md:max-lg:justify-center md:max-lg:px-0")}
              >
                {Icon && <Icon className="size-5 shrink-0" strokeWidth={1.5} aria-hidden />}
                <span className={cn(rail && "md:max-lg:sr-only")}>{t(item.key)}</span>
                {badges[item.key] && (
                  <span
                    className={cn(
                      "ml-auto min-w-5 rounded-full bg-brand-500 px-1.5 text-center text-xs leading-5 font-medium text-black tabular-nums",
                      rail && "md:max-lg:absolute md:max-lg:top-0 md:max-lg:right-1",
                    )}
                  >
                    <span aria-hidden>{counts[item.key] > 99 ? "99+" : counts[item.key]}</span>
                    <span className="sr-only">{badges[item.key]}</span>
                  </span>
                )}
              </Link>
              {item.children && (
                <ul className={cn("mt-0.5 flex flex-col gap-0.5", rail && "md:max-lg:hidden")}>
                  {item.children.map((c) => (
                    <li key={c.key}>
                      <Link href={c.href} aria-current={isActive(c.href, pathname) ? "page" : undefined} className={cn(row(isActive(c.href, pathname)), "pl-11")}>
                        {t(c.key)}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function TopBar({ onMenu }: { onMenu: () => void }) {
  const t = useTranslations("admin");
  const user = useUser();
  const router = useRouter();
  const search = useRef<HTMLInputElement>(null);

  // "/" focuses the global search, unless the user is typing somewhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key !== "/" || el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName)) return;
      e.preventDefault();
      search.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const iconBtn = cn("inline-flex size-10 shrink-0 items-center justify-center rounded-full hover:bg-muted [&_svg]:size-5", focus);
  return (
    <header className="sticky top-0 z-30 flex print:hidden h-14 items-center gap-2 border-b border-border bg-background px-2 md:px-4">
      <button type="button" onClick={onMenu} aria-label={t("openMenu")} className={cn(iconBtn, "lg:hidden")}>
        <Menu strokeWidth={1.5} />
      </button>
      {/* Order number or phone -> Orders; ISBN or title -> Inventory; a name -> Customers (support). */}
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          const q = search.current?.value.trim();
          if (q && user) router.push(searchTarget(q, user.role));
        }}
        className="relative max-w-xl flex-1"
      >
        <Search className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-muted-foreground" strokeWidth={1.5} aria-hidden />
        <input
          ref={search}
          type="search"
          aria-label={t("search")}
          aria-keyshortcuts="/"
          placeholder={t("searchPlaceholder")}
          className="h-10 w-full rounded-full border border-input bg-muted pr-10 pl-10 text-sm outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40"
        />
        <kbd className="pointer-events-none absolute top-1/2 right-3 hidden -translate-y-1/2 rounded border border-border px-1.5 text-xs text-muted-foreground sm:block">
          /
        </kbd>
      </form>
      <div className="ml-auto flex items-center gap-1">
        <NotificationBell />
        <UserMenu />
      </div>
    </header>
  );
}

function UserMenu() {
  const t = useTranslations("admin");
  const tl = useTranslations("locale");
  const tr = useTranslations("roles");
  const ta = useTranslations("auth");
  const user = useUser();
  const locale = useLocale();
  const { switchTo } = useSwitchLocale();
  if (!user) return null;
  const item = cn("flex h-9 cursor-default items-center gap-2 rounded-md px-2 outline-none data-highlighted:bg-muted");
  return (
    <DeferredMenu
      triggerProps={{ className: cn("flex h-10 items-center gap-2 rounded-full pr-2 pl-1 hover:bg-muted", focus) }}
      trigger={
        <>
          <span className="flex size-8 items-center justify-center rounded-full bg-black text-xs font-medium text-white" aria-hidden>
            {user.fullName.charAt(0).toUpperCase()}
          </span>
          {/* the user's name is the button's name (visible from sm; screen readers on phones too) and it opens a menu */}
          <span className="sr-only sm:not-sr-only sm:max-w-40 sm:truncate">{user.fullName}</span>
          <ChevronDown className="size-4" strokeWidth={1.5} aria-hidden />
        </>
      }
      contentProps={{ className: "z-50 min-w-56 rounded-lg border border-border bg-background p-1 text-sm shadow-lg" }}
      content={(M) => (
        <>
          <div className="px-2 py-2">
            <p className="font-medium">{user.fullName}</p>
            <p className="text-muted-foreground">{tr(user.role)}</p>
          </div>
          <M.Separator className="my-1 h-px bg-border" />
          <M.Label className="px-2 py-1 text-xs text-muted-foreground">{tl("label")}</M.Label>
          <M.RadioGroup value={locale} onValueChange={(v) => switchTo(v as (typeof LOCALES)[number])}>
            {LOCALES.map((l) => (
              <M.RadioItem key={l} value={l} lang={l} className={cn(item, "pl-7 relative")}>
                <M.ItemIndicator className="absolute left-2 size-2 rounded-full bg-brand-500" />
                {tl(l)}
              </M.RadioItem>
            ))}
          </M.RadioGroup>
          <M.Separator className="my-1 h-px bg-border" />
          <M.Item asChild className={item}>
            <Link href="/change-password">
              <KeyRound className="size-4" strokeWidth={1.5} aria-hidden />
              {ta("changePasswordTitle")}
            </Link>
          </M.Item>
          <M.Item className={item} onSelect={() => void signOut()}>
            <LogOut className="size-4" strokeWidth={1.5} aria-hidden />
            {t("signOut")}
          </M.Item>
        </>
      )}
    />
  );
}

"use client";

import type { CartLineView } from "@repo/contracts";
import { CART_MAX_QUANTITY } from "@repo/contracts/constants";
import { Minus, Plus, ShoppingBag } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { useUser } from "@/components/session-provider";
import { BookCover } from "@/components/shop/book-cover";
import { Totals } from "@/components/shop/totals";
import { Button, buttonVariants } from "@/components/ui/button";
import { blocking, cartApi, cartErrorKey, cartStore } from "@/lib/cart";
import { useCart } from "@/lib/use-cart";
import { formatXaf, languageName } from "@/lib/format";
import { cn } from "@/lib/utils";

/** "Broché · Français": the edition of a cart or order line (§11.8). */
export function useEditionLabel() {
  const t = useTranslations("catalog");
  const locale = useLocale();
  return (l: { format: string; language: string }) => `${t(`formats.${l.format}`)} · ${languageName(l.language, locale)}`;
}

/** Cart lines with quantity steppers, remove, and a warning + fix for each line that cannot be bought as it is. */
export function CartLines({ items, onNavigate }: { items: CartLineView[]; onNavigate?: () => void }) {
  return (
    <ul className="flex flex-col divide-y divide-border">
      {items.map((l) => (
        <CartLine key={l.variantId} line={l} onNavigate={onNavigate} />
      ))}
    </ul>
  );
}

function CartLine({ line: l, onNavigate }: { line: CartLineView; onNavigate?: () => void }) {
  const t = useTranslations("cart");
  const edition = useEditionLabel();
  const [error, setError] = useState<string>();
  const set = (q: number) => {
    setError(undefined);
    cartStore.setQuantity(l.variantId, q).catch((e: unknown) => setError(t(`errors.${cartErrorKey(e)}`)));
  };
  const max = Math.min(CART_MAX_QUANTITY, Math.max(l.available, 1));
  const unavailable = l.issue === "UNAVAILABLE" || l.issue === "OUT_OF_STOCK";
  return (
    <li className="flex gap-4 py-4">
      <Link href={`/p/${l.slug}?edition=${l.isbn13}`} onClick={onNavigate} tabIndex={-1} aria-hidden className="w-16 shrink-0 md:w-20">
        <BookCover src={l.imageUrl} alt="" sizes="80px" />
      </Link>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <Link href={`/p/${l.slug}?edition=${l.isbn13}`} onClick={onNavigate} className="line-clamp-2 font-medium outline-none hover:underline focus-visible:underline">
              {l.title}
            </Link>
            <p className="text-sm text-muted-foreground">{edition(l)}</p>
            <p className="text-sm text-muted-foreground tabular-nums">{formatXaf(l.unitPriceXaf)}</p>
          </div>
          <p className={cn("shrink-0 font-medium tabular-nums", unavailable && "text-muted-foreground line-through")}>{formatXaf(l.lineTotalXaf)}</p>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {!unavailable && (
            <div role="group" aria-label={t("quantityOf", { title: l.title })} className="flex h-10 items-center rounded-full border border-border">
              <Step label={t("decrease")} disabled={l.quantity <= 1} onClick={() => set(l.quantity - 1)}>
                <Minus strokeWidth={1.5} />
              </Step>
              <output aria-live="polite" className="w-7 text-center text-sm tabular-nums">
                {l.quantity}
              </output>
              <Step label={t("increase")} disabled={l.quantity >= max} onClick={() => set(l.quantity + 1)}>
                <Plus strokeWidth={1.5} />
              </Step>
            </div>
          )}
          <button
            type="button"
            onClick={() => set(0)}
            aria-label={t("removeOf", { title: l.title })}
            className="text-sm underline underline-offset-4 outline-none hover:text-brand-700 focus-visible:ring-[3px] focus-visible:ring-ring"
          >
            {t("remove")}
          </button>
        </div>
        {l.issue && (
          <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-danger">
            <span>{l.issue === "INSUFFICIENT_STOCK" ? t("issues.INSUFFICIENT_STOCK", { count: l.available }) : t(`issues.${l.issue}`)}</span>
            {l.issue === "INSUFFICIENT_STOCK" && (
              <button type="button" onClick={() => set(l.available)} className="font-medium text-foreground underline underline-offset-4 outline-none hover:text-brand-700 focus-visible:ring-[3px] focus-visible:ring-ring">
                {t("setToMax", { count: l.available })}
              </button>
            )}
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
      </div>
    </li>
  );
}

function Step({ label, disabled, onClick, children }: { label: string; disabled: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-10 items-center justify-center rounded-full outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring disabled:opacity-40 [&_svg]:size-4"
    >
      {children}
    </button>
  );
}

/** Empty, loading and error states shared by the drawer and the cart page (U5: never a spinner without a way out). */
export function CartStatus({ onNavigate }: { onNavigate?: () => void }) {
  const t = useTranslations("cart");
  const { status, cart } = useCart();
  if (status === "error")
    return (
      <div role="alert" className="flex flex-col items-start gap-3 py-6">
        <p className="text-danger">{t("loadError")}</p>
        <button type="button" onClick={() => void cartStore.load(true)} className={buttonVariants({ variant: "secondary" })}>
          {t("retry")}
        </button>
      </div>
    );
  if (status !== "ready")
    return (
      <p role="status" className="py-6 text-muted-foreground">
        {t("loading")}
      </p>
    );
  if (cart.items.length > 0) return null;
  return (
    <div className="flex flex-col items-center gap-4 rounded-3xl bg-muted px-6 py-12 text-center">
      <ShoppingBag className="size-12 text-muted-foreground" strokeWidth={1} aria-hidden />
      <p className="text-muted-foreground">{t("empty")}</p>
      <Link href="/" onClick={onNavigate} className={buttonVariants({ variant: "secondary" })}>
        {t("continue")}
      </Link>
    </div>
  );
}

/** §11.4 cart drawer body (loaded on first open): lines, subtotal, Checkout (orange) and View cart (black pill). */
export function CartDrawerBody() {
  const t = useTranslations("cart");
  const { cart, status } = useCart();
  const close = () => cartStore.setOpen(false);
  const fix = cart.items.some(blocking);
  return (
    <div className="-mx-6 flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-6">
        <CartStatus onNavigate={close} />
        {status === "ready" && <CartLines items={cart.items} onNavigate={close} />}
      </div>
      {status === "ready" && cart.items.length > 0 && (
        <div className="flex flex-col gap-3 border-t border-border px-6 pt-4">
          <Totals subtotalXaf={cart.subtotalXaf} feeXaf={null} />
          <p className="text-sm text-muted-foreground">{t(fix ? "fixFirst" : "deliveryNext")}</p>
          <Link
            href="/checkout"
            onClick={close}
            aria-disabled={fix || undefined}
            className={cn(buttonVariants({ size: "lg" }), fix && "pointer-events-none opacity-50")}
            tabIndex={fix ? -1 : undefined}
          >
            {t("checkout")}
          </Link>
          <Link href="/cart" onClick={close} className={buttonVariants({ variant: "secondary", size: "lg" })}>
            {t("viewCart")}
          </Link>
        </div>
      )}
    </div>
  );
}

/**
 * The cart page: lines on the left; delivery estimate (`delivery`, rendered on the server for the chosen place or
 * the default address), subtotal, fee and estimated total (U4, before sign-in) and Checkout on the right.
 */
export function CartPageView({ delivery, feeXaf }: { delivery: React.ReactNode; feeXaf: number | null }) {
  const t = useTranslations("cart");
  const user = useUser();
  const { cart, status } = useCart();
  const fix = cart.items.some(blocking);
  return (
    <div className="flex flex-col gap-8">
      <h1 className="text-[28px] md:text-[40px]">{t("title")}</h1>
      <CartStatus />
      {status === "ready" && cart.items.length > 0 && (
        <div className="grid items-start gap-8 lg:grid-cols-[1fr_400px] lg:gap-12">
          <section aria-label={t("lines")} className="border-y border-border">
            <CartLines items={cart.items} />
          </section>
          <section aria-label={t("summary")} className="flex flex-col gap-5 rounded-3xl bg-muted p-6 lg:sticky lg:top-20">
            <div className="flex items-start gap-3 text-sm [&_svg]:size-5">{delivery}</div>
            <Totals subtotalXaf={cart.subtotalXaf} feeXaf={feeXaf} estimated />
            {fix && (
              <p role="alert" className="text-sm text-danger">
                {t("fixFirst")}
              </p>
            )}
            <Link
              href="/checkout"
              aria-disabled={fix || undefined}
              tabIndex={fix ? -1 : undefined}
              className={cn(buttonVariants({ size: "lg" }), fix && "pointer-events-none opacity-50")}
            >
              {t("checkout")}
            </Link>
            {!user && <p className="text-sm text-muted-foreground">{t("signInNext")}</p>}
          </section>
        </div>
      )}
    </div>
  );
}

/**
 * Expired order: puts its editions back in the cart (the cart was emptied at checkout), one call per line. Lines
 * the cart refuses (out of stock, no longer sold) are skipped and counted; with none skipped, the cart opens.
 */
export function ReorderButton({ lines }: { lines: { variantId: string; quantity: number }[] }) {
  const t = useTranslations("orders");
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ added: number; skipped: number }>();
  async function reorder() {
    setBusy(true);
    setResult(undefined);
    let added = 0;
    for (const l of lines) {
      try {
        await cartApi.add(l.variantId, l.quantity);
        added++;
      } catch {
        // skipped: counted below
      }
    }
    await cartStore.load(true);
    setBusy(false);
    if (added === lines.length) router.push("/cart");
    else setResult({ added, skipped: lines.length - added });
  }
  return (
    <div className="flex flex-col items-start gap-3">
      <Button variant="secondary" disabled={busy} onClick={() => void reorder()}>
        {busy ? t("reordering") : t("reorder")}
      </Button>
      {result && (
        <p role="status" className="text-sm">
          {t("reorderPartial", result)}{" "}
          {result.added > 0 && (
            <Link href="/cart" className="font-medium underline underline-offset-4 hover:text-brand-700">
              {t("viewCart")}
            </Link>
          )}
        </p>
      )}
    </div>
  );
}

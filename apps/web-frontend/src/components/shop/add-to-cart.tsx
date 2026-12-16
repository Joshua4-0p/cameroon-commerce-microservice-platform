"use client";

import { ShoppingBag } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { cartApi, cartErrorKey, cartStore, type NewCartLine } from "@/lib/cart";

/** Adds to the cart at once (optimistic) and opens the drawer; the server's cart follows, or the line is taken back. */
export function useAddToCart() {
  const t = useTranslations("cart");
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const add = async (line: NewCartLine, quantity: number, then: "drawer" | "checkout") => {
    setError(undefined);
    if (then === "drawer") cartStore.setOpen(true);
    setPending(true);
    try {
      await cartStore.add(line, quantity);
      if (then === "checkout") router.push("/checkout");
    } catch (e) {
      cartStore.setOpen(false);
      setError(t(`errors.${cartErrorKey(e)}`));
    } finally {
      setPending(false);
    }
  };
  return { add, error, pending, clear: () => setError(undefined) };
}

/** Product card quick add (§11.5): an icon button, shown on hover on desktop. Adds one copy of the given edition. */
export function QuickAddButton({ line, label, className }: { line: NewCartLine; label: string; className?: string }) {
  const { add, error, clear } = useAddToCart();
  useEffect(() => {
    if (!error) return;
    const id = setTimeout(clear, 4000);
    return () => clearTimeout(id);
  }, [error, clear]);
  return (
    <>
      <button type="button" aria-label={label} className={className} onClick={() => void add(line, 1, "drawer")}>
        <ShoppingBag strokeWidth={1.5} />
      </button>
      <div role="alert" className="pointer-events-none fixed inset-x-0 bottom-6 z-50 flex justify-center px-4">
        {error && <p className="rounded-full bg-black px-5 py-3 text-sm text-white shadow-lg">{error}</p>}
      </div>
    </>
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

"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cartApi, cartStore } from "@/lib/cart";

// Its own module (not cart-lines.tsx): the order page ships only this button, not the cart's lines and steppers (U1).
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

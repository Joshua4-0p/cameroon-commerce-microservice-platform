"use client";

import { ShoppingBag } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { cartErrorKey, cartStore, type NewCartLine } from "@/lib/cart";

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
// The style lives here, not in a prop: a prop would be serialised into the page payload once per card (home HTML weight).
const QUICK_ADD =
  "absolute right-3 bottom-3 flex size-10 items-center justify-center rounded-full bg-white text-black shadow-md outline-none transition-opacity duration-200 hover:bg-neutral-50 focus-visible:opacity-100 focus-visible:ring-[3px] focus-visible:ring-ring md:opacity-0 md:group-hover:opacity-100 [&_svg]:size-5";

export function QuickAddButton({ line, label }: { line: NewCartLine; label: string }) {
  const { add, error, clear } = useAddToCart();
  useEffect(() => {
    if (!error) return;
    const id = setTimeout(clear, 4000);
    return () => clearTimeout(id);
  }, [error, clear]);
  return (
    <>
      <button type="button" aria-label={label} className={QUICK_ADD} onClick={() => void add(line, 1, "drawer")}>
        <ShoppingBag strokeWidth={1.5} />
      </button>
      {/* mounted with its text (an inserted role="alert" is announced): no empty live region per card on the page */}
      {error && (
        <div role="alert" className="pointer-events-none fixed inset-x-0 bottom-6 z-50 flex justify-center px-4">
          <p className="rounded-full bg-black px-5 py-3 text-sm text-white shadow-lg">{error}</p>
        </div>
      )}
    </>
  );
}

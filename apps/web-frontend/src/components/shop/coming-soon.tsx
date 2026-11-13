"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";

/**
 * A cart button that exists before the cart does (Phase 5): clicking shows a short "coming soon" toast.
 * ponytail: swap the onClick for the real add-to-cart when the cart ships.
 */
export function ComingSoonButton(props: Omit<React.ComponentProps<"button">, "onClick" | "type">) {
  const t = useTranslations("catalog");
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!shown) return;
    const id = setTimeout(() => setShown(false), 3500);
    return () => clearTimeout(id);
  }, [shown]);
  return (
    <>
      <button type="button" {...props} onClick={() => setShown(true)} />
      <div role="status" className="pointer-events-none fixed inset-x-0 bottom-6 z-50 flex justify-center px-4">
        {shown && <p className="rounded-full bg-black px-5 py-3 text-sm text-white shadow-lg">{t("cartSoon")}</p>}
      </div>
    </>
  );
}

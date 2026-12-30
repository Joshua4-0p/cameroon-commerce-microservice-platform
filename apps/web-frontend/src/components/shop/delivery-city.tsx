"use client";

import { useTranslations } from "next-intl";
import { lazy, Suspense, useState } from "react";
import { Sheet, SheetContent } from "@/components/ui/sheet";

// The picker (selects, live quote) loads only when the customer opens it (U1). React.lazy, not next/dynamic: it is
// only rendered after a click, so it needs no SSR bail-out, and next/dynamic's loader costs ~1 KB gz on the page.
const DeliveryCityPicker = lazy(() => import("@/components/shop/delivery-city-picker").then((m) => ({ default: m.DeliveryCityPicker })));

/** "Change" / "Choose your city" link of the product page's delivery estimate. */
export function ChangeDeliveryCity({ hasPlace }: { hasPlace: boolean }) {
  const t = useTranslations("shipping");
  const ta = useTranslations("addressForm");
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="text-sm underline underline-offset-4 outline-none hover:text-brand-700 focus-visible:ring-[3px] focus-visible:ring-ring"
      >
        {t(hasPlace ? "changePlace" : "choosePlace")}
      </button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="center" title={t("pickerTitle")} closeLabel={t("close")} className="max-w-xl">
          {open && (
            <Suspense fallback={<p role="status" className="text-muted-foreground">{ta("loading")}</p>}>
              <DeliveryCityPicker onDone={() => setOpen(false)} />
            </Suspense>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}

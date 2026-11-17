"use client";

import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Sheet, SheetContent } from "@/components/ui/sheet";

// The picker (selects, live quote) loads only when the customer opens it (U1).
const DeliveryCityPicker = dynamic(() => import("@/components/shop/delivery-city-picker").then((m) => m.DeliveryCityPicker), { ssr: false });

/** "Change" / "Choose your city" link of the product page's delivery estimate. */
export function ChangeDeliveryCity({ hasPlace }: { hasPlace: boolean }) {
  const t = useTranslations("shipping");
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
          {open && <DeliveryCityPicker onDone={() => setOpen(false)} />}
        </SheetContent>
      </Sheet>
    </>
  );
}

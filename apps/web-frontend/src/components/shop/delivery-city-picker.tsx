"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { LocationPicker } from "@/components/location-picker";
import { Button } from "@/components/ui/button";
import { EMPTY_LOCATION, parseShipTo, SHIP_TO_COOKIE, shipToCookie } from "@/lib/locations";

const saved = () => parseShipTo(document.cookie.match(new RegExp(`(?:^|; )${SHIP_TO_COOKIE}=([^;]*)`))?.[1]);

/** Region → Division → City (→ quarter) with the live quote; the choice is kept in a cookie for every product page. */
export function DeliveryCityPicker({ onDone }: { onDone: () => void }) {
  const t = useTranslations("shipping");
  const router = useRouter();
  const [value, setValue] = useState(() => saved() ?? EMPTY_LOCATION);
  return (
    <form
      className="flex max-h-[75dvh] flex-col gap-4 overflow-y-auto"
      onSubmit={(e) => {
        e.preventDefault();
        document.cookie = shipToCookie(value);
        router.refresh();
        onDone();
      }}
    >
      <LocationPicker idPrefix="ship-to" compact value={value} onChange={setValue} />
      <Button type="submit" variant="secondary" className="self-end" disabled={!value.cityId}>
        {t("usePlace")}
      </Button>
    </form>
  );
}

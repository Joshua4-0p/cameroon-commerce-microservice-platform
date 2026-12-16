import { Truck } from "lucide-react";
import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { CartPageView } from "@/components/shop/cart-lines";
import { ChangeDeliveryCity } from "@/components/shop/delivery-city";
import { deliveryQuote, EstimateText } from "@/components/shop/delivery-estimate";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("cart"))("title"), robots: { index: false } };
}

/** The cart (F03), signed in or not. The lines live in the browser's cart store; the delivery estimate is read here. */
export default async function CartPage() {
  const estimate = await deliveryQuote();
  return (
    <CartPageView
      feeXaf={estimate?.quote?.feeXaf ?? null}
      delivery={
        <>
          <Truck aria-hidden strokeWidth={1.5} className="shrink-0" />
          <div className="flex flex-col items-start gap-1">
            <EstimateText estimate={estimate} />
            <ChangeDeliveryCity hasPlace={!!estimate} />
          </div>
        </>
      }
    />
  );
}

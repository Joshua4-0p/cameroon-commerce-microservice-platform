import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import ShopNotFound from "@/app/(shop)/not-found";
import { ShopChrome } from "@/components/shop/shop-chrome";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("notFound"))("title") };
}

/** Unmatched URLs (/contact, an old link) and notFound() outside the shop group: the shop's 404, in its chrome. */
export default function NotFound() {
  return (
    <ShopChrome>
      <ShopNotFound />
    </ShopChrome>
  );
}

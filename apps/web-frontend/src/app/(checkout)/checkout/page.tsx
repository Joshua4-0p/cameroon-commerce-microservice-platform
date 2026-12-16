import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Checkout } from "@/components/checkout";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("checkout"))("title"), robots: { index: false } };
}

export default function CheckoutPage() {
  return <Checkout />;
}

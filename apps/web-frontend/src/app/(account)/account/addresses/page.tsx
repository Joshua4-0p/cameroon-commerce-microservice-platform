import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { AddressBook } from "@/components/account/address-book";

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getTranslations("addresses"))("title") };
}

/** Account > Addresses (F07). The (account) layout requires a signed-in user. */
export default function AddressesPage() {
  return <AddressBook />;
}

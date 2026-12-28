import { LegalPageView, legalMetadata } from "@/components/shop/legal-page";

export const generateMetadata = () => legalMetadata("returns");

export default function Page() {
  return <LegalPageView page="returns" />;
}

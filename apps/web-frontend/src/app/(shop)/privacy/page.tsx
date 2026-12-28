import { LegalPageView, legalMetadata } from "@/components/shop/legal-page";

export const generateMetadata = () => legalMetadata("privacy");

export default function Page() {
  return <LegalPageView page="privacy" />;
}

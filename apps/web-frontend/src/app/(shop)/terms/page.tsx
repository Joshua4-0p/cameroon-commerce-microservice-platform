import { LegalPageView, legalMetadata } from "@/components/shop/legal-page";

export const generateMetadata = () => legalMetadata("terms");

export default function Page() {
  return <LegalPageView page="terms" />;
}

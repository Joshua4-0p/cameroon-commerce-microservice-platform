import { formatPhone, phoneDigits } from "./phone";

/** Placeholder text wordmark until the store has a real name and logo. Change it here only. */
export const STORE_NAME = "Librairie";

/** The shop's public origin (canonical URLs, Open Graph, sitemap, JSON-LD). Server-side only; set SITE_URL in production. */
export const SITE_URL = (process.env.SITE_URL || process.env.WEB_URL || "http://localhost:3000").replace(/\/+$/, "");

/** U4 contact details for the footer, supplied by the owner (Cameroonian numbers, with or without +237). Unset = not shown. */
export const CONTACT = {
  phone: process.env.NEXT_PUBLIC_CONTACT_PHONE ?? "",
  whatsapp: process.env.NEXT_PUBLIC_CONTACT_WHATSAPP ?? "",
  email: process.env.NEXT_PUBLIC_CONTACT_EMAIL ?? "",
};

/** tel:, wa.me and mailto: links for the contact details that are set; `number` is written "+237 6 71 23 45 67". */
export function contactLinks(c: typeof CONTACT) {
  const intl = (p: string) => `237${phoneDigits(p)}`;
  const shown = (p: string) => `+237 ${formatPhone(phoneDigits(p))}`;
  return {
    phone: c.phone.trim() ? { href: `tel:+${intl(c.phone)}`, number: shown(c.phone) } : null,
    whatsapp: c.whatsapp.trim() ? { href: `https://wa.me/${intl(c.whatsapp)}`, number: shown(c.whatsapp) } : null,
    email: c.email.trim() ? { href: `mailto:${c.email.trim()}`, address: c.email.trim() } : null,
  };
}

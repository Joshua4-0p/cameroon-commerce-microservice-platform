import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { SITE_URL } from "@/lib/brand";

/** Shop pages are crawlable; signed-in, checkout, cart and search-result pages are not. */
export default async function robots(): Promise<MetadataRoute.Robots> {
  await connection(); // SITE_URL is read at request time, not frozen at build
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/admin", "/account", "/checkout", "/cart", "/search", "/sign-in", "/sign-up", "/change-password"] },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}

import Link from "next/link";
import { cacheLife } from "next/cache";
import { getTranslations } from "next-intl/server";
import { BackToTop, NewsletterForm, RotatingMessage } from "@/components/shop/chrome-widgets";
import { type MenuCategory, SiteHeader } from "@/components/shop/site-header";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { STORE_NAME } from "@/lib/brand";
import { API_INTERNAL_URL } from "@/lib/session";

/** Top-level categories for the menu and footer, cached for minutes. Errors are not cached (thrown, caught below). */
async function fetchTopCategories(): Promise<MenuCategory[]> {
  "use cache";
  cacheLife("minutes");
  const res = await fetch(`${API_INTERNAL_URL}/categories`);
  if (!res.ok) throw new Error(`GET /categories ${res.status}`);
  const { items = [] } = (await res.json()) as { items?: (MenuCategory & { parentId?: string })[] };
  return items.filter((c) => !c.parentId).map(({ name, slug }) => ({ name, slug }));
}

async function getTopCategories() {
  try {
    return await fetchTopCategories();
  } catch (e) {
    console.error("categories unavailable", e);
    return []; // graceful: the menu shows only "Deals"
  }
}

const link = "underline-offset-4 outline-none hover:underline focus-visible:underline";

/** §11.4 global chrome for shop and account pages: announcement bar, header, black footer, back-to-top. */
export async function ShopChrome({ children }: { children: React.ReactNode }) {
  // Sequential on purpose: the locale (a cookie) makes this request-time, so the build never calls the gateway.
  const t = await getTranslations();
  const categories = await getTopCategories();
  return (
    <>
      <div className="bg-black text-[13px] text-white">
        <div className="mx-auto grid h-9 max-w-[1440px] grid-cols-[1fr_auto] items-center gap-4 px-4 md:grid-cols-[1fr_2fr_1fr] md:px-8">
          <Link href="/#faq" className={`hidden md:block ${link}`}>
            {t("announcement.help")} →
          </Link>
          <RotatingMessage messages={[t("announcement.payment"), t("announcement.delivery")]} />
          <Link href="#contact" className={`justify-self-end ${link}`}>
            {t("announcement.contact")} →
          </Link>
        </div>
      </div>
      <SiteHeader categories={categories} />
      <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-14 md:px-8 md:py-24">{children}</main>
      <footer className="px-4 pb-4 md:px-8 md:pb-8">
        <div className="mx-auto max-w-[1440px] rounded-xl bg-black px-6 py-12 text-white md:px-12 md:py-16">
          <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-4">
            <FooterColumn title={t("footer.popular")}>
              {categories.slice(0, 5).map((c) => (
                <li key={c.slug}>
                  <Link prefetch={false} href={`/c/${c.slug}`} className={link}>
                    {c.name}
                  </Link>
                </li>
              ))}
              <li>
                <Link prefetch={false} href="/sales" className={link}>
                  {t("header.deals")}
                </Link>
              </li>
            </FooterColumn>
            <FooterColumn title={t("footer.service")} id="contact">
              <li>
                <Link href="/#faq" className={link}>
                  {t("footer.faq")}
                </Link>
              </li>
              <li>{t("footer.contact")}</li>
              <li>
                <Link prefetch={false} href="/account/orders" className={link}>
                  {t("footer.track")}
                </Link>
              </li>
              <li>{t("footer.returns")}</li>
            </FooterColumn>
            {/* ponytail: info pages are plain text until they exist (no route in §9 yet) */}
            <FooterColumn title={t("footer.info")}>
              <li>{t("footer.about")}</li>
              <li>{t("footer.terms")}</li>
              <li>{t("footer.privacy")}</li>
              <li>{t("footer.delivery")}</li>
            </FooterColumn>
            <div className="min-w-0">
              <h2 className="mb-4 text-base">{t("footer.newsletter")}</h2>
              <p className="mb-4 text-sm text-white/80">{t("footer.newsletterText")}</p>
              <NewsletterForm />
            </div>
          </div>
          <div className="mt-12 flex flex-col gap-6 border-t border-white/20 pt-6 text-sm md:flex-row md:items-center md:justify-between">
            <div className="flex items-center gap-6">
              <span className="text-xl tracking-tight">{STORE_NAME}</span>
              <LocaleSwitcher dark />
            </div>
            <ul aria-label={t("footer.payments")} className="flex gap-2">
              {["MTN MoMo", "Orange Money"].map((p) => (
                <li key={p} className="rounded-full border border-white/30 px-3 py-1 text-xs font-medium">
                  {p}
                </li>
              ))}
            </ul>
            <p className="text-white/80">
              {`© ${STORE_NAME} · ${t("footer.terms")} · ${t("footer.privacy")}`}
            </p>
          </div>
        </div>
      </footer>
      <BackToTop />
    </>
  );
}

function FooterColumn({ title, id, children }: { title: string; id?: string; children: React.ReactNode }) {
  return (
    <div id={id}>
      <h2 className="mb-4 text-base">{title}</h2>
      <ul className="flex flex-col gap-3 text-sm text-white/80">{children}</ul>
    </div>
  );
}

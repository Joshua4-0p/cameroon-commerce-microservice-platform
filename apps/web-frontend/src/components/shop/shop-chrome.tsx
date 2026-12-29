import Link from "next/link";
import type { CatalogCategory } from "@repo/contracts";
import { getLocale, getTranslations } from "next-intl/server";
import { ChatButton } from "@/components/chat/chat-dock";
import { BackToTop, NewsletterForm, RotatingMessage } from "@/components/shop/chrome-widgets";
import { type MenuCategory, SiteHeader } from "@/components/shop/site-header";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { CONTACT, contactLinks, STORE_NAME } from "@/lib/brand";
import { catName, getCategories } from "@/lib/catalog";

/** Category tree for the menu and footer, names in the page's language. Graceful: the menu then shows only "Deals". */
async function getMenu(locale: string): Promise<MenuCategory[]> {
  try {
    const cats = await getCategories();
    const item = (c: CatalogCategory) => ({ name: catName(c, locale), slug: c.slug });
    return cats.filter((c) => !c.parentId).map((c) => ({ ...item(c), children: cats.filter((s) => s.parentId === c.id).map(item) }));
  } catch (e) {
    console.error("categories unavailable", e);
    return [];
  }
}

const link = "rounded-sm underline-offset-4 outline-none hover:underline focus-visible:underline focus-visible:ring-[3px] focus-visible:ring-ring";

/** §11.4 global chrome for shop and account pages: announcement bar, header, black footer, back-to-top. */
export async function ShopChrome({ children }: { children: React.ReactNode }) {
  // Sequential on purpose: the locale (a cookie) makes this request-time, so the build never calls the gateway.
  const [t, locale] = await Promise.all([getTranslations(), getLocale()]);
  const categories = await getMenu(locale);
  const contact = contactLinks(CONTACT);
  return (
    <>
      {/* WCAG 2.4.1: the first Tab stop skips the announcement bar and the header */}
      <a href="#content" className="sr-only rounded-full border border-border bg-background px-4 py-2 text-sm text-foreground shadow-md outline-none focus:not-sr-only focus:fixed focus:px-4 focus:py-2 focus:top-2 focus:left-2 focus:z-[60] focus-visible:ring-[3px] focus-visible:ring-ring">
        {t("common.skipToContent")}
      </a>
      <div className="bg-black text-[13px] text-white">
        <div className="mx-auto grid h-9 max-w-[1440px] grid-cols-[minmax(0,1fr)_auto] items-center gap-4 px-4 md:grid-cols-[1fr_2fr_1fr] md:px-8">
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
      <main id="content" tabIndex={-1} className="mx-auto w-full outline-none max-w-[1440px] flex-1 px-4 pt-6 pb-14 md:px-8 md:pt-8 md:pb-24">{children}</main>
      <footer className="px-4 pb-4 md:px-8 md:pb-8">
        <div className="mx-auto max-w-[1440px] rounded-xl bg-black px-6 py-12 text-white md:px-12 md:py-16">
          <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-4">
            <FooterColumn title={t("footer.popular")}>
              {categories.slice(0, 5).map((c) => (
                <li key={c.slug}>
                  <Link href={`/c/${c.slug}`} className={link}>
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
              {/* U4: "Contact us →" in the announcement bar lands on this column. Chat always; the rest when the owner set it. */}
              <li>
                <ChatButton className={link} />
              </li>
              {contact.phone && (
                <li>
                  <a href={contact.phone.href} className={link}>
                    {t("footer.phone", { number: contact.phone.number })}
                  </a>
                </li>
              )}
              {contact.whatsapp && (
                <li>
                  <a href={contact.whatsapp.href} target="_blank" rel="noopener noreferrer" className={link}>
                    {t("footer.whatsapp", { number: contact.whatsapp.number })}
                  </a>
                </li>
              )}
              {contact.email && (
                <li>
                  <a href={contact.email.href} className={`break-all ${link}`}>
                    {contact.email.address}
                  </a>
                </li>
              )}
              <li>
                <Link prefetch={false} href="/account/orders" className={link}>
                  {t("footer.track")}
                </Link>
              </li>
              <li>
                <Link href="/returns" className={link}>
                  {t("footer.returns")}
                </Link>
              </li>
            </FooterColumn>
            {/* ponytail: About and Delivery stay plain, muted text (not link-styled) until those pages exist */}
            <FooterColumn title={t("footer.info")}>
              <li className="text-white/55">{t("footer.about")}</li>
              <li>
                <Link href="/terms" className={link}>
                  {t("footer.terms")}
                </Link>
              </li>
              <li>
                <Link href="/privacy" className={link}>
                  {t("footer.privacy")}
                </Link>
              </li>
              <li className="text-white/55">{t("footer.delivery")}</li>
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
            <div className="flex flex-col gap-1 text-white/80 md:items-end">
              <p>
                © {STORE_NAME} ·{" "}
                <Link href="/terms" className={`underline ${link}`}>
                  {t("footer.terms")}
                </Link>{" "}
                ·{" "}
                <Link href="/privacy" className={`underline ${link}`}>
                  {t("footer.privacy")}
                </Link>
              </p>
              {/* §11.9 data credit; photo credits are on /credits */}
              <p className="text-[13px]">
                {t("footer.bookData")} ·{" "}
                <Link href="/credits" className={`underline ${link}`}>
                  {t("footer.credits")}
                </Link>
              </p>
            </div>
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

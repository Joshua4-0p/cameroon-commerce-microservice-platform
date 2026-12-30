import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import manifest from "../../../../public/images/home/manifest.json";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("credits");
  return { title: t("title") };
}

const link = "underline underline-offset-4 outline-none hover:text-brand-700 focus-visible:ring-[3px] focus-visible:ring-ring";

/** §11.9 credits: Open Library for book data and covers, the photographer of every editorial photo. */
export default async function CreditsPage() {
  const [t, locale] = await Promise.all([getTranslations("credits"), getLocale()]);
  return (
    <article className="mx-auto max-w-3xl">
      <h1 className="text-[28px] leading-tight md:text-[40px]">{t("title")}</h1>
      <p className="mt-3 text-muted-foreground">{t("intro")}</p>
      <h2 className="mt-12 text-xl tracking-normal">{t("bookDataTitle")}</h2>
      <p className="mt-3 text-muted-foreground">
        {t("bookDataText")}{" "}
        <a href="https://openlibrary.org" className={link}>
          openlibrary.org
        </a>
      </p>
      <h2 className="mt-12 text-xl tracking-normal">{t("photosTitle")}</h2>
      <ul className="mt-4 divide-y divide-border border-y border-border text-sm">
        {manifest.map((p) => (
          <li key={p.file} className="flex flex-col gap-1 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
            <span>{locale === "en" ? p.alt.en : p.alt.fr}</span>
            <span className="shrink-0 text-muted-foreground">
              <a href={p.sourceUrl} className={link}>
                {t("photoBy", { name: p.photographer })}
              </a>{" "}
              · <a href="https://unsplash.com/license" className={link}>{t("license")}</a>
            </span>
          </li>
        ))}
      </ul>
    </article>
  );
}

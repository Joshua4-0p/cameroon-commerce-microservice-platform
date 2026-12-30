import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { LegalPage } from "@/lib/legal";

type Section = { h: string; p: string[] };

export async function legalMetadata(page: LegalPage): Promise<Metadata> {
  const t = await getTranslations(`legal.${page}`);
  return { title: t("title"), description: t.raw("description") as string, alternates: { canonical: `/${page}` } };
}

/**
 * Terms of sale, privacy policy, returns policy (FR/EN). DRAFTS until a lawyer reviews them: the banner says so, and
 * the bracketed placeholders ([RCCM], [ADDRESS]...) are for the owner to fill in.
 */
export async function LegalPageView({ page }: { page: LegalPage }) {
  const [t, tc] = await Promise.all([getTranslations(`legal.${page}`), getTranslations("legal.common")]);
  const sections = t.raw("sections") as Section[];
  return (
    <article className="mx-auto max-w-3xl">
      <h1 className="text-[28px] leading-tight md:text-[40px]">{t("title")}</h1>
      <p className="mt-3 text-sm text-muted-foreground">{tc.raw("updated") as string}</p>
      <p role="note" className="mt-6 rounded-lg border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
        {tc.raw("draft") as string}
      </p>
      <p className="mt-8 text-muted-foreground">{t.raw("intro") as string}</p>
      {sections.map((s, i) => (
        <section key={i} aria-labelledby={`${page}-${i}`} className="mt-10">
          <h2 id={`${page}-${i}`} className="text-xl tracking-normal">
            {s.h}
          </h2>
          {s.p.map((p, j) => (
            <p key={j} className="mt-3 leading-relaxed">
              {p}
            </p>
          ))}
        </section>
      ))}
      <nav aria-label={tc("others")} className="mt-14 flex flex-wrap gap-6 border-t border-border pt-6 text-sm">
        {(["terms", "privacy", "returns"] as const)
          .filter((p) => p !== page)
          .map((p) => (
            <Link key={p} href={`/${p}`} className="underline underline-offset-4 outline-none hover:text-brand-700 focus-visible:ring-[3px] focus-visible:ring-ring">
              {tc(`link.${p}`)}
            </Link>
          ))}
      </nav>
    </article>
  );
}

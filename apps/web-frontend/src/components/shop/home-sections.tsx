import type { CatalogCategory, CatalogProduct } from "@repo/contracts";
import { BookOpen, MessageCircle, Plus, RotateCcw, Smartphone, Truck } from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import manifest from "../../../public/images/home/manifest.json";
import { BookCover } from "@/components/shop/book-cover";
import { Carousel, TabbedCarousel } from "@/components/shop/carousel";
import { NewsletterForm } from "@/components/shop/chrome-widgets";
import { ProductCard } from "@/components/shop/product-card";
import { buttonVariants } from "@/components/ui/button";
import { catName } from "@/lib/catalog";
import { cardPrice } from "@/lib/edition";
import { formatXaf, languageName } from "@/lib/format";
import { cn } from "@/lib/utils";

// Editorial photos (Unsplash, credits in manifest.json and on /credits), §11.9.
type Photo = { src: string; width: number; height: number; alt: string };
function photo(file: string, locale: string): Photo {
  const p = manifest.find((m) => m.file === file);
  if (!p) throw new Error(`missing home photo ${file}`);
  return { src: `/images/home/${file}`, width: p.width, height: p.height, alt: locale === "en" ? p.alt.en : p.alt.fr };
}

const sectionTitle = "text-[28px] leading-tight md:text-[40px]";
const underlined = "underline underline-offset-4 outline-none focus-visible:ring-[3px] focus-visible:ring-ring";
export const UNDER_PRICE = 5000;

/** 1 · Hero slideshow: 3 slides, two-photo split on desktop, eyebrow + 64 px headline + underlined link, dots. */
export async function Hero() {
  const [t, locale] = await Promise.all([getTranslations("home.hero"), getLocale()]);
  const slides = [
    { key: "s1", a: "hero-1a-reading.webp", b: "hero-1b-bookshelves.webp", href: "/search?sort=newest" },
    { key: "s2", a: "hero-2a-classroom.webp", b: "hero-2b-school-books.webp", href: "/c/scolaire" },
    { key: "s3", a: "hero-3a-young-reader.webp", b: "hero-3b-reader-bookshelf.webp", href: "/c/litterature-africaine" },
  ] as const;
  return (
    <section>
      <Carousel label={t("label")} indicator="dots" itemClassName="w-full">
        {slides.map((s, i) => {
          const [a, b] = [photo(s.a, locale), photo(s.b, locale)];
          return (
            <div key={s.key} className="relative grid h-[480px] overflow-hidden rounded-xl bg-neutral-50 md:h-[600px] md:grid-cols-2">
              <div className="relative">
                {/* the first slide's photo is the page's LCP image: the only preloaded image on the page */}
                <Image src={a.src} alt={a.alt} fill sizes="(min-width: 1440px) 688px, (min-width: 768px) 50vw, 100vw" preload={i === 0} className="object-cover" />
              </div>
              <div className="relative hidden md:block">
                <Image src={b.src} alt={b.alt} fill sizes="(min-width: 1440px) 688px, 50vw" className="object-cover" />
              </div>
              <div aria-hidden className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/25 to-transparent" />
              {/* on the two-photo split the caption stays on the left photo (W1: it ran onto the right one at 1366 px) */}
              <div className="absolute inset-x-0 bottom-0 p-6 text-white md:right-1/2 md:p-10 xl:p-12">
                <p className="text-xs font-medium tracking-[0.08em] uppercase">{t(`${s.key}.eyebrow`)}</p>
                <h2 className="mt-3 text-[40px] leading-[1.05] text-balance md:text-[48px] xl:text-[64px]">{t(`${s.key}.title`)}</h2>
                <Link href={s.href} className={cn("mt-6 inline-block text-lg", underlined)}>
                  {t(`${s.key}.cta`)}
                </Link>
              </div>
            </div>
          );
        })}
      </Carousel>
    </section>
  );
}

/** 2 · Shop by category: 8 tiles; a sideways scroll on phones. */
export async function ShopByCategory({ categories }: { categories: CatalogCategory[] }) {
  const [t, locale] = await Promise.all([getTranslations("home"), getLocale()]);
  if (categories.length === 0) return null;
  return (
    <section>
      <h2 className={cn(sectionTitle, "text-center")}>{t("categoriesTitle")}</h2>
      <ul className="-mx-4 mt-8 flex snap-x gap-4 overflow-x-auto px-4 scrollbar-none md:mx-0 md:grid md:grid-cols-4 md:gap-6 md:overflow-visible md:px-0 lg:grid-cols-8">
        {categories.map((c) => (
          <li key={c.id} className="w-36 shrink-0 snap-start md:w-auto">
            <Link href={`/c/${c.slug}`} className="group flex flex-col items-center gap-3 rounded-lg outline-none focus-visible:ring-[3px] focus-visible:ring-ring">
              <div className="relative aspect-square w-full overflow-hidden rounded-lg bg-neutral-50">
                {c.imageUrl ? (
                  <Image src={c.imageUrl} alt="" fill sizes="(min-width: 1440px) 160px, (min-width: 1024px) 11vw, (min-width: 768px) 22vw, 144px" className="object-cover transition-transform duration-200 ease-out group-hover:scale-105" />
                ) : (
                  <BookOpen aria-hidden strokeWidth={1.5} className="absolute inset-0 m-auto size-10 text-neutral-500" />
                )}
              </div>
              <span className="text-center text-sm group-hover:underline md:text-[15px]">{catName(c, locale)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

function PhotoTile({ img, title, cta, href, sizes, className }: { img: Photo; title: string; cta: string; href: string; sizes: string; className?: string }) {
  return (
    <div className={cn("group relative overflow-hidden rounded-xl bg-neutral-50", className)}>
      <Image src={img.src} alt={img.alt} fill sizes={sizes} className="object-cover transition-transform duration-200 ease-out group-hover:scale-[1.02]" />
      <div aria-hidden className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/10 to-transparent" />
      <div className="absolute inset-x-0 bottom-0 p-6 text-white md:p-8">
        <h3 className="text-2xl leading-tight md:text-[32px]">{title}</h3>
        {/* the link covers the whole tile */}
        <Link href={href} className={cn("mt-3 inline-block after:absolute after:inset-0", underlined)}>
          {cta}
        </Link>
      </div>
    </div>
  );
}

/** 3 · Collage: one large banner left, two stacked right. */
export async function Collage() {
  const [t, locale] = await Promise.all([getTranslations("home.collage"), getLocale()]);
  return (
    <section className="grid gap-4 md:h-[640px] md:grid-cols-2 md:grid-rows-2 md:gap-6">
      <PhotoTile img={photo("collage-novels.webp", locale)} title={t("novels.title")} cta={t("novels.cta")} href="/c/romans-fiction" sizes="(min-width: 768px) 50vw, 100vw" className="h-[360px] md:row-span-2 md:h-auto" />
      <PhotoTile img={photo("collage-children.webp", locale)} title={t("children.title")} cta={t("children.cta")} href="/c/jeunesse" sizes="(min-width: 768px) 50vw, 100vw" className="h-[240px] md:h-auto" />
      <PhotoTile img={photo("collage-school.webp", locale)} title={t("school.title")} cta={t("school.cta")} href="/c/scolaire" sizes="(min-width: 768px) 50vw, 100vw" className="h-[240px] md:h-auto" />
    </section>
  );
}

const cards = (books: CatalogProduct[]) => books.map((p) => <ProductCard key={p.id} product={p} />);

/** 4 and 7 · Title + tabbed carousel. Empty tabs are dropped; the section hides when nothing is left. */
export function TabbedBooks({ id, title, text, tabs }: { id?: string; title: string; text?: string; tabs: { label: string; books: CatalogProduct[] }[] }) {
  const filled = tabs.filter((t) => t.books.length > 0);
  if (filled.length === 0) return null;
  return (
    <section id={id} className="scroll-mt-24">
      <div className="mx-auto mb-8 max-w-2xl text-center">
        <h2 className={sectionTitle}>{title}</h2>
        {text && <p className="mt-3 text-muted-foreground">{text}</p>}
      </div>
      <TabbedCarousel label={title} tabs={filled.map((t) => ({ label: t.label, content: cards(t.books) }))} />
    </section>
  );
}

/** 5 · "Why buy from us": black panel, light headline, 3 dark cards with a photo each. */
export async function WhyUs() {
  const [t, locale] = await Promise.all([getTranslations("home.why"), getLocale()]);
  const items = [
    { key: "momo", file: "why-mobile-money.webp" },
    { key: "delivery", file: "why-delivery.webp" },
    { key: "chat", file: "why-chat-support.webp" },
  ] as const;
  return (
    <section className="rounded-xl bg-black px-6 py-12 text-white md:px-16 md:py-20">
      <h2 className={cn(sectionTitle, "max-w-xl")}>{t("title")}</h2>
      <ul className="mt-10 grid gap-6 md:grid-cols-3">
        {items.map(({ key, file }) => {
          const img = photo(file, locale);
          return (
            <li key={key} className="overflow-hidden rounded-lg bg-white/10">
              <div className="relative aspect-[4/3]">
                <Image src={img.src} alt={img.alt} fill sizes="(min-width: 768px) 30vw, 100vw" className="object-cover" />
              </div>
              <div className="p-6">
                <h3 className="text-xl">{t(`${key}.title`)}</h3>
                <p className="mt-2 text-sm text-white/80">{t(`${key}.text`)}</p>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** 6 · Sale banner: photo left, black text panel right with the orange call to action. */
export async function SaleBanner() {
  const [t, locale] = await Promise.all([getTranslations("home.sale"), getLocale()]);
  const img = photo("sale-banner.webp", locale);
  const price = formatXaf(UNDER_PRICE);
  return (
    <section className="grid grid-cols-1 overflow-hidden rounded-xl md:grid-cols-2">
      <div className="relative h-[280px] md:h-auto md:min-h-[440px]">
        <Image src={img.src} alt={img.alt} fill sizes="(min-width: 768px) 50vw, 100vw" className="object-cover" />
      </div>
      <div className="flex flex-col items-start justify-center gap-4 bg-black px-6 py-12 text-white md:px-16">
        <p className="text-xs font-medium tracking-[0.08em] uppercase">{t("eyebrow")}</p>
        <h2 className={sectionTitle}>{t("title", { price })}</h2>
        <p className="text-white/80">{t("text")}</p>
        <Link href={`/search?maxPrice=${UNDER_PRICE}`} className={cn(buttonVariants({ size: "lg" }), "mt-4 h-auto min-h-12 py-3 text-center whitespace-normal")}>
          {t("cta", { price })}
        </Link>
      </div>
    </section>
  );
}

/** 8 · Book of the month: blurred backdrop, large cover, 3 highlight callouts, "Discover". */
export async function BookOfTheMonth({ book }: { book: CatalogProduct | null }) {
  const [t, tc, locale] = await Promise.all([getTranslations("home.botm"), getTranslations("catalog"), getLocale()]);
  if (!book) return null;
  const backdrop = photo("book-of-the-month-backdrop.webp", locale);
  const { amount } = cardPrice(book);
  const editions = book.variants.map((v) => `${languageName(v.language, locale)} · ${tc(`formats.${v.format}`)}`);
  const callouts = [
    t("by", { authors: book.authors.join(", ") }),
    editions.length > 0 ? t("editions", { count: editions.length, list: editions.join(", ") }) : null,
    [book.pageCount && t("pages", { pages: book.pageCount }), book.publishedYear && t("year", { year: book.publishedYear })].filter(Boolean).join(" · ") || null,
    t("price", { price: formatXaf(amount) }),
  ].filter((c): c is string => Boolean(c)).slice(0, 3);
  return (
    <section className="relative isolate overflow-hidden rounded-xl bg-black text-white">
      {/* blurred, so a small rendition is enough; 40 % keeps white/80 text at AA (4.5:1) over its brightest area */}
      <Image src={backdrop.src} alt="" fill sizes="640px" className="-z-10 scale-110 object-cover opacity-40 blur-2xl" />
      <div className="grid items-center gap-10 px-6 py-12 md:grid-cols-[minmax(0,360px)_1fr] md:gap-16 md:px-16 md:py-20">
        <BookCover src={book.imageUrls[0]} alt={tc("coverOf", { title: book.title })} sizes="(min-width: 768px) 360px, 80vw" className="mx-auto w-full max-w-[320px] bg-white/90" />
        <div>
          <p className="text-xs font-medium tracking-[0.08em] uppercase">{t("eyebrow")}</p>
          <h2 className={cn(sectionTitle, "mt-3")}>{book.title}</h2>
          {book.description && <p className="mt-4 line-clamp-3 max-w-2xl text-white/80">{book.description}</p>}
          <ul className="mt-8 grid gap-3 sm:grid-cols-3">
            {callouts.map((c) => (
              <li key={c} className="rounded-lg bg-white/10 p-4 text-sm">
                {c}
              </li>
            ))}
          </ul>
          <Link
            href={`/p/${book.slug}`}
            className="mt-8 inline-flex h-12 items-center rounded-full bg-white px-8 text-base font-medium text-black outline-none hover:bg-neutral-50 focus-visible:ring-[3px] focus-visible:ring-brand-500"
          >
            {t("cta")}
          </Link>
        </div>
      </div>
    </section>
  );
}

/** 9 · Numbers: real database counts only, hidden until meaningful (§11.4). */
export const MEANINGFUL_TITLES = 100;
export async function Numbers({ titles, shelves }: { titles: number; shelves: number }) {
  const [t, locale] = await Promise.all([getTranslations("home.numbers"), getLocale()]);
  if (titles < MEANINGFUL_TITLES) return null;
  const n = new Intl.NumberFormat(locale);
  const items = [
    { big: t("titles", { count: n.format(titles) }), text: t("titlesText") },
    { big: t("shelves", { count: n.format(shelves) }), text: t("shelvesText") },
  ];
  return (
    <section aria-label={t("title")} className="grid gap-4 md:grid-cols-2 md:gap-6">
      {items.map((i) => (
        <div key={i.big} className="rounded-xl bg-neutral-50 px-8 py-10 md:px-12 md:py-14">
          <p className="text-[40px] leading-none md:text-[64px]">{i.big}</p>
          <p className="mt-3 text-muted-foreground">{i.text}</p>
        </div>
      ))}
    </section>
  );
}

/** 11 · Collections grid: 4 photo tiles. */
export async function Collections() {
  const [t, locale] = await Promise.all([getTranslations("home.collections"), getLocale()]);
  // ponytail: "Literary prizes" (§11.4) points at literary fiction until books carry prize data.
  const items = [
    { key: "cameroon", file: "collection-cameroonian-authors.webp", href: "/c/auteurs-camerounais" },
    { key: "literary", file: "collection-literary-prizes.webp", href: "/c/litterature-generale" },
    { key: "classics", file: "collection-classics.webp", href: "/c/classiques" },
    { key: "selfHelp", file: "collection-self-improvement.webp", href: "/c/developpement-personnel" },
  ] as const;
  return (
    <section>
      <h2 className={cn(sectionTitle, "mb-8 text-center")}>{t("title")}</h2>
      <ul className="grid grid-cols-2 gap-4 md:grid-cols-4 md:gap-6">
        {items.map((c) => (
          <li key={c.key}>
            <PhotoTile img={photo(c.file, locale)} title={t(c.key)} cta={t("cta")} href={c.href} sizes="(min-width: 768px) 25vw, 50vw" className="aspect-[4/5]" />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 12 · Help grid: icon + title + one line. */
export async function HelpGrid() {
  const t = await getTranslations("home.help");
  const items = [
    { key: "chat", Icon: MessageCircle },
    { key: "momo", Icon: Smartphone },
    { key: "tracked", Icon: Truck },
    { key: "returns", Icon: RotateCcw },
  ] as const;
  return (
    <section>
      <h2 className={cn(sectionTitle, "mb-10 text-center")}>{t("title")}</h2>
      <ul className="grid grid-cols-2 gap-x-6 gap-y-10 md:grid-cols-4">
        {items.map(({ key, Icon }) => (
          <li key={key} className="flex flex-col items-center gap-3 text-center">
            <span className="flex size-14 items-center justify-center rounded-full bg-neutral-50 [&_svg]:size-6">
              <Icon strokeWidth={1.5} aria-hidden />
            </span>
            <h3 className="text-lg">{t(`${key}.title`)}</h3>
            <p className="text-sm text-muted-foreground">{t(`${key}.text`)}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 13 · Quick links: pills. */
export async function QuickLinks() {
  const t = await getTranslations("home.quick");
  const pill = "inline-flex h-11 items-center rounded-full border border-border px-5 text-[15px] outline-none hover:border-black focus-visible:ring-[3px] focus-visible:ring-ring";
  const links = [
    { label: t("newArrivals"), href: "/search?sort=newest" },
    { label: t("bestSellers"), href: "/#featured" },
    { label: t("deals"), href: "/sales", deal: true },
    { label: t("under", { price: formatXaf(UNDER_PRICE) }), href: `/search?maxPrice=${UNDER_PRICE}` },
    { label: t("schoolYear"), href: "/c/scolaire" },
  ];
  return (
    <nav aria-label={t("title")}>
      <ul className="flex flex-wrap justify-center gap-3">
        {links.map((l) => (
          <li key={l.href}>
            <Link href={l.href} className={cn(pill, l.deal && "font-medium text-brand-700")}>
              {l.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** 16 · FAQ: black panel, dark accordion (native <details>: no JS). */
export async function Faq() {
  const t = await getTranslations("home.faq");
  const keys = ["delivery", "payment", "returns", "tracking", "school", "contact"] as const;
  return (
    <section id="faq" className="scroll-mt-24 rounded-xl bg-black px-6 py-12 text-white md:px-16 md:py-20">
      <h2 className={sectionTitle}>{t("title")}</h2>
      <div className="mt-8 divide-y divide-white/20 border-y border-white/20">
        {keys.map((k) => (
          <details key={k} className="group">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-6 py-5 text-lg outline-none focus-visible:ring-[3px] focus-visible:ring-brand-500 md:text-xl">
              {t(`${k}.q`)}
              <Plus aria-hidden strokeWidth={1.5} className="size-5 shrink-0 transition-transform duration-200 group-open:rotate-45" />
            </summary>
            <p className="max-w-3xl pb-6 text-white/80">{t(`${k}.a`)}</p>
          </details>
        ))}
      </div>
    </section>
  );
}

/** 17 · Email sign-up band: grey band, light headline, pill input with a black button. */
export async function SignUpBand() {
  const t = await getTranslations("home.newsletter");
  return (
    <section className="rounded-xl bg-neutral-50 px-6 py-14 text-center md:py-20">
      <h2 className={sectionTitle}>{t("title")}</h2>
      <p className="mt-3 text-muted-foreground">{t("text")}</p>
      <div className="mx-auto mt-8 max-w-md">
        <NewsletterForm light buttonLabel={t("button")} />
      </div>
    </section>
  );
}

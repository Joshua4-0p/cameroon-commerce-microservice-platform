import type { CatalogProduct } from "@repo/contracts";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { QuickAddButton } from "@/components/shop/add-to-cart";
import { BookCover } from "@/components/shop/book-cover";
import { bookStock, cardPrice, editionPrice, initialEdition } from "@/lib/edition";
import { formatXaf } from "@/lib/format";

/** Card cover width: 2 columns on phones, 3 on tablets, 4 on desktop (grid and carousels alike). */
export const CARD_SIZES = "(min-width: 1440px) 300px, (min-width: 1024px) 22vw, (min-width: 768px) 30vw, 46vw";

const badge = "rounded-full px-2.5 py-1 text-xs font-medium";

/**
 * §11.5 product card (Wonder anatomy): cover tile, badges top-left, author in small uppercase grey, title on two
 * lines, price, edition chips ("FR · Paperback") and a quick add-to-cart (on hover on desktop, an icon on mobile).
 */
export function ProductCard({ product, sizes = CARD_SIZES }: { product: CatalogProduct & { isNew?: boolean }; sizes?: string }) {
  const t = useTranslations("catalog");
  const href = `/p/${product.slug}`;
  const { amount, from } = cardPrice(product);
  const stock = bookStock(product.variants);
  const price = formatXaf(amount);
  const quick = initialEdition(product.variants); // the first edition in stock
  return (
    <article className="group relative flex h-full flex-col gap-3">
      <div className="relative">
        <Link href={href} tabIndex={-1} aria-hidden className="block">
          <BookCover src={product.imageUrls[0]} alt="" sizes={sizes} className="transition-transform duration-200 ease-out group-hover:scale-[1.02]" />
        </Link>
        <div className="pointer-events-none absolute top-3 left-3 flex flex-col items-start gap-1.5">
          {product.isNew && <span className={`${badge} bg-black text-white`}>{t("badges.new")}</span>}
          {stock.kind === "low" && <span className={`${badge} bg-brand-500 text-black`}>{t("badges.lastCopies")}</span>}
          {stock.kind === "out" && <span className={`${badge} bg-white text-black ring-1 ring-border`}>{t("badges.out")}</span>}
        </div>
        {stock.kind !== "out" && quick && (
          <QuickAddButton
            label={t("quickAdd", { title: product.title, edition: `${quick.language.toUpperCase()} · ${t(`formats.${quick.format}`)}` })}
            line={{
              variantId: quick.id,
              productId: product.id,
              slug: product.slug,
              title: product.title,
              authors: product.authors,
              imageUrl: product.imageUrls[0],
              format: quick.format,
              language: quick.language,
              isbn13: quick.isbn13,
              unitPriceXaf: editionPrice(product.priceXaf, quick),
              available: quick.stockAvailable,
            }}
            className="absolute right-3 bottom-3 flex size-10 items-center justify-center rounded-full bg-white text-black shadow-md outline-none transition-opacity duration-200 hover:bg-neutral-50 focus-visible:opacity-100 focus-visible:ring-[3px] focus-visible:ring-ring md:opacity-0 md:group-hover:opacity-100 [&_svg]:size-5"
          />
        )}
      </div>
      <div className="flex flex-1 flex-col gap-1.5">
        <p className="line-clamp-1 text-xs tracking-[0.08em] text-muted-foreground uppercase">{[...new Set(product.authors)].join(", ")}</p>
        <h3 className="line-clamp-2 text-[15px] leading-snug tracking-normal md:text-base">
          <Link href={href} className="outline-none hover:underline focus-visible:underline">
            {product.title}
          </Link>
        </h3>
        <p className="text-[15px] font-medium">{from ? t("from", { price }) : price}</p>
        <ul className="mt-auto flex flex-wrap gap-1.5 pt-1">
          {product.variants.slice(0, 3).map((v) => (
            <li key={v.id} className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
              {`${v.language.toUpperCase()} · ${t(`formats.${v.format}`)}`}
            </li>
          ))}
        </ul>
      </div>
    </article>
  );
}

/** §11.5 grid: 4 columns on desktop, 2 on phones. */
export function ProductGrid({ products }: { products: CatalogProduct[] }) {
  return (
    <ul className="grid grid-cols-2 gap-x-4 gap-y-10 md:grid-cols-3 md:gap-x-6 xl:grid-cols-4">
      {products.map((p) => (
        <li key={p.id}>
          <ProductCard product={p} />
        </li>
      ))}
    </ul>
  );
}

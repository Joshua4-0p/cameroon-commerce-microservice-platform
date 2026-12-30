import type { CatalogProduct } from "@repo/contracts";

/** Open Graph locale for the page language (the shop is in Cameroon). */
export const ogLocale = (locale: string) => (locale === "en" ? "en_CM" : "fr_CM");

const FORMAT_SCHEMA = { PAPERBACK: "https://schema.org/Paperback", HARDCOVER: "https://schema.org/Hardcover", POCKET: "https://schema.org/Paperback" } as const;

/**
 * schema.org structured data for a book page: a Book that is also a Product, one Offer per active edition (price in
 * XAF, ISBN-13 as SKU and GTIN, availability) and the editions as `workExample` (format, language, ISBN).
 */
export function bookJsonLd(book: CatalogProduct, pageUrl: string) {
  const editions = book.variants.filter((v) => v.isActive);
  const availability = (n: number) => (n > 0 ? "https://schema.org/InStock" : "https://schema.org/OutOfStock");
  return {
    "@context": "https://schema.org",
    "@type": ["Book", "Product"],
    name: book.title,
    ...(book.subtitle && { alternativeHeadline: book.subtitle }),
    author: book.authors.map((name) => ({ "@type": "Person", name })),
    ...(book.publisher && { publisher: { "@type": "Organization", name: book.publisher } }),
    ...(book.publishedYear && { datePublished: String(book.publishedYear) }),
    ...(book.pageCount && { numberOfPages: book.pageCount }),
    ...(book.description && { description: book.description }),
    image: book.imageUrls,
    url: pageUrl,
    ...(editions[0] && { isbn: editions[0].isbn13, sku: editions[0].isbn13 }),
    offers: editions.map((v) => ({
      "@type": "Offer",
      sku: v.isbn13,
      gtin13: v.isbn13,
      price: v.priceXaf,
      priceCurrency: "XAF",
      availability: availability(v.stockAvailable),
      itemCondition: "https://schema.org/NewCondition",
      url: `${pageUrl}?edition=${v.isbn13}`,
    })),
    workExample: editions.map((v) => ({
      "@type": "Book",
      isbn: v.isbn13,
      bookFormat: FORMAT_SCHEMA[v.format],
      inLanguage: v.language,
    })),
  };
}

/** JSON for a <script type="application/ld+json">: "<" escaped so a title cannot close the script tag. */
export const jsonLdScript = (data: unknown) => JSON.stringify(data).replace(/</g, "\\u003c");

import type { CatalogProduct } from "@repo/contracts";
import { expect, it } from "vitest";
import { bookJsonLd, jsonLdScript } from "./seo";

const v = (id: string, over: Partial<CatalogProduct["variants"][number]>) => ({
  id, productId: "b1", format: "PAPERBACK" as const, language: "fr", isbn13: "9782070360024", priceXaf: 4800,
  stockOnHand: 3, stockReserved: 0, stockAvailable: 3, lowStockThreshold: 2, isActive: true, ...over,
});
const book = {
  id: "b1", slug: "l-etranger", title: "L'Étranger </script>", authors: ["Albert Camus"], categoryId: "c", priceXaf: 4800,
  imageUrls: ["https://cdn/x.jpg"], isActive: true, createdAt: "", updatedAt: "",
  variants: [v("e1", {}), v("e2", { format: "HARDCOVER", language: "en", isbn13: "9780679720201", priceXaf: 9000, stockAvailable: 0 }), v("e3", { isActive: false })],
} as unknown as CatalogProduct;

it("one XAF offer per active edition with its ISBN and availability", () => {
  const ld = bookJsonLd(book, "https://shop.cm/p/l-etranger");
  expect(ld["@type"]).toEqual(["Book", "Product"]);
  expect(ld.offers).toEqual([
    expect.objectContaining({ sku: "9782070360024", gtin13: "9782070360024", price: 4800, priceCurrency: "XAF", availability: "https://schema.org/InStock", url: "https://shop.cm/p/l-etranger?edition=9782070360024" }),
    expect.objectContaining({ sku: "9780679720201", price: 9000, availability: "https://schema.org/OutOfStock" }),
  ]);
  expect(ld.workExample).toEqual([
    { "@type": "Book", isbn: "9782070360024", bookFormat: "https://schema.org/Paperback", inLanguage: "fr" },
    { "@type": "Book", isbn: "9780679720201", bookFormat: "https://schema.org/Hardcover", inLanguage: "en" },
  ]);
  expect(jsonLdScript(ld)).not.toContain("</script>");
});

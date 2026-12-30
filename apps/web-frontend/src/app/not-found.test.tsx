import { expect, it, vi } from "vitest";

vi.mock("@/components/shop/shop-chrome", () => ({ ShopChrome: "shop-chrome" }));
vi.mock("@/app/(shop)/not-found", () => ({ default: "shop-not-found" }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => `notFound.${key}` }));

import NotFound, { generateMetadata } from "./not-found";

it("an unmatched URL gets the shop's localised 404 inside the shop chrome (not Next's bare English page)", async () => {
  const tree = NotFound() as React.ReactElement<{ children: React.ReactElement }>;
  expect(tree.type).toBe("shop-chrome");
  expect(tree.props.children.type).toBe("shop-not-found");
  expect(await generateMetadata()).toEqual({ title: "notFound.title" });
});

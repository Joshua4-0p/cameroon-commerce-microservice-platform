import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));

import { Totals } from "./totals";

const rows = (html: string) => [...html.matchAll(/<dt[^>]*>(.*?)<\/dt><dd[^>]*>(.*?)<\/dd>/g)].map((m) => `${m[1]}=${m[2].replace(/\u00a0/g, " ")}`);

it("subtotal + delivery fee + total (U4), estimated before checkout", () => {
  expect(rows(renderToStaticMarkup(<Totals subtotalXaf={8000} feeXaf={1000} estimated />))).toEqual([
    "subtotal=8 000 FCFA",
    "deliveryEstimated=1 000 FCFA",
    "totalEstimated=9 000 FCFA",
  ]);
  expect(rows(renderToStaticMarkup(<Totals subtotalXaf={12500} feeXaf={0} />))).toEqual(["subtotal=12 500 FCFA", "delivery=0 FCFA", "total=12 500 FCFA"]);
});

it("no place yet: asks for the city and says the total excludes delivery", () => {
  expect(rows(renderToStaticMarkup(<Totals subtotalXaf={5000} feeXaf={null} />))).toEqual([
    "subtotal=5 000 FCFA",
    "delivery=deliveryUnknown",
    "totalWithoutDelivery=5 000 FCFA",
  ]);
});

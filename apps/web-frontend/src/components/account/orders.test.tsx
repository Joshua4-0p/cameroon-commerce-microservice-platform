import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key, useLocale: () => "fr" }));

import { STATUS_TONE } from "@/lib/orders";
import { OrderStatusBadge, OrderTimeline } from "./orders";

it("timeline: one entry per status change, oldest first, Douala time in the page's language", () => {
  const html = renderToStaticMarkup(
    <OrderTimeline
      history={[
        { toStatus: "PENDING_PAYMENT", reason: "Order placed", at: "2026-12-16T11:31:43.695Z" },
        { fromStatus: "PENDING_PAYMENT", toStatus: "EXPIRED", reason: "Payment window expired", at: "2026-12-16T11:47:00.000Z" },
      ]}
    />,
  );
  const entries = [...html.matchAll(/<li[^>]*>.*?<p[^>]*>(.*?)<\/p>.*?<time dateTime="([^"]+)">(.*?)<\/time>/g)].map((m) => [m[1], m[2], m[3]]);
  expect(entries).toEqual([
    ["timeline.PENDING_PAYMENT", "2026-12-16T11:31:43.695Z", expect.stringContaining("12:31")], // UTC+1
    ["timeline.EXPIRED", "2026-12-16T11:47:00.000Z", expect.stringContaining("12:47")],
  ]);
  expect(entries[0][2]).toMatch(/déc/); // French month
  expect(html).not.toContain("Order placed"); // backend reasons are English: never shown
});

it("status badges keep their §11.6 meaning", () => {
  expect(renderToStaticMarkup(<OrderStatusBadge status="PENDING_PAYMENT" />)).toContain("text-warning");
  expect(STATUS_TONE).toMatchObject({ PAID: "success", SHIPPED: "info", DELIVERED: "success", EXPIRED: "neutral", CANCELLED: "neutral" });
});

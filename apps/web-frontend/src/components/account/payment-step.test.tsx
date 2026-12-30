import type { PaymentView } from "@repo/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.mock("next-intl", () => {
  const t = Object.assign((key: string, v?: object) => (v ? `${key}${JSON.stringify(v)}` : key), { rich: (key: string) => key });
  return { useTranslations: () => t };
});
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));

import { PaymentStep, type PaymentStepProps } from "./payment-step";

const base: PaymentStepProps = { orderId: "o1", orderNumber: "CMD-00042", totalXaf: 8000, reservedUntil: "13:34", latest: null, options: { testMode: true, testAmountXaf: 25 }, serverNow: Date.now() };
const render = (p: Partial<PaymentStepProps>) => renderToStaticMarkup(<PaymentStep {...base} {...p} />).replace(/&quot;/g, "\"").replace(/\u00a0/g, " ");
const checked = (html: string) => [...html.matchAll(/<input type="radio"([^>]*)\/>([^<]*)<\/label>/g)].filter((m) => m[1].includes("checked")).map((m) => m[2]);
const pay = (over: Partial<PaymentView>): PaymentView => ({
  id: "p1",
  orderId: "o1",
  channel: "MTN_MOMO",
  status: "PENDING",
  amountXaf: 8000,
  chargedXaf: 25,
  testMode: true,
  payerPhone: "+237677123456",
  ussdCode: "*126#",
  expiresAt: new Date(Date.now() + 120_000).toISOString(),
  createdAt: new Date().toISOString(),
  needsRefund: false,
  orderPaid: false,
  ...over,
});

it("form: the account phone is prefilled and pre-selects its operator (F05); TEST MODE banner with the charged amount (R5)", () => {
  const html = render({ accountPhone: "+237699123456" });
  expect(html).toContain('value="6 99 12 34 56"');
  expect(checked(html)).toEqual(["channels.ORANGE_MONEY"]);
  expect(html).toContain("guessed");
  expect(html).toContain('testAmount{"amount":"25 FCFA","total":"8 000 FCFA"}');
  expect(html).toContain('start{"amount":"25 FCFA"}');
  expect(checked(render({ accountPhone: "+237222123456" }))).toEqual([]); // no known prefix: the customer chooses
});

it("live mode: no banner, the order total is asked", () => {
  const html = render({ options: { testMode: false } });
  expect(html).not.toContain("testMode");
  expect(html).toContain('start{"amount":"8 000 FCFA"}');
});

it("waiting (F06): approve on the phone, the USSD code, the countdown; no form", () => {
  const html = render({ latest: pay({}) });
  expect(html).toContain("waitingTitle");
  expect(html).toContain('"phone":"6 77 12 34 56"');
  expect(html).toContain("ussd");
  expect(html).toMatch(/role="timer"[^>]*>timeLeft\{"time":"(2:00|1:59)"\}/);
  expect(html).not.toContain("<form");
  // a retry after a 503 can return the PENDING attempt before Campay gave a code: no code line, the rest stays
  const noCode = render({ latest: pay({ ussdCode: undefined }) });
  expect(noCode).toContain("waitingTitle");
  expect(noCode).not.toContain("ussd");
});

it("failed / expired: says so, then a new attempt with the last number and operator", () => {
  const failed = render({ latest: pay({ status: "FAILED", channel: "ORANGE_MONEY", payerPhone: "+237699000111" }), accountPhone: "+237677123456" });
  expect(failed).toContain("failedTitle");
  expect(failed).toContain("<form");
  expect(failed).toContain('value="6 99 00 01 11"');
  expect(checked(failed)).toEqual(["channels.ORANGE_MONEY"]);
  expect(render({ latest: pay({ status: "EXPIRED" }) })).toContain('expiredText{"time":"13:34"}');
});

it("confirming, success and refund screens", () => {
  expect(render({ latest: pay({ status: "SUCCESSFUL" }) })).toContain("confirmingTitle");
  expect(render({ latest: pay({ status: "SUCCESSFUL", orderPaid: true }) })).toContain('successTitle{"number":"CMD-00042"}');
  const refund = render({ latest: pay({ status: "SUCCESSFUL", needsRefund: true }) });
  expect(refund).toContain("refundTitle");
  expect(refund).toContain('href="#contact"');
  expect(refund).not.toContain("<form"); // the money was taken: no new attempt from here
});

it("countdown in server time: a phone clock an hour behind still shows the 2 minutes left, not 62", () => {
  const hour = 3_600_000;
  const html = render({ serverNow: Date.now() + hour, latest: pay({ expiresAt: new Date(Date.now() + hour + 120_000).toISOString() }) });
  expect(html).toMatch(/timeLeft\{"time":"(1:59|2:00)"\}/);
});

import { expect, it } from "vitest";
import { contactLinks } from "./brand";

it("U4 footer contact: tel:, wa.me and mailto: links for what the owner set, written the Cameroonian way", () => {
  expect(contactLinks({ phone: "+237671234567", whatsapp: "699 12 34 56", email: " contact@example.cm " })).toEqual({
    phone: { href: "tel:+237671234567", number: "+237 6 71 23 45 67" },
    whatsapp: { href: "https://wa.me/237699123456", number: "+237 6 99 12 34 56" },
    email: { href: "mailto:contact@example.cm", address: "contact@example.cm" },
  });
});

it("unset details are not shown (the column keeps its 'Chat with us' entry)", () => {
  expect(contactLinks({ phone: "", whatsapp: " ", email: "" })).toEqual({ phone: null, whatsapp: null, email: null });
});

"use client";

import type { ShippingQuoteResponse } from "@repo/contracts";
import { useTranslations } from "next-intl";
import { Field, fieldAria } from "@/components/form-field";
import { LocationPicker } from "@/components/location-picker";
import { PhoneInput } from "@/components/phone-input";
import { Input } from "@/components/ui/input";
import type { AddressField, AddressFormValue } from "@/lib/address";
import type { LocationValue } from "@/lib/locations";

/**
 * The delivery address (G10, U3): location + live quote, landmark, recipient name and phone. Controlled; the parent
 * decides validity with `addressErrors(value)` and passes the fields to flag in `invalid` (after a submit attempt,
 * plus the API's `issueFields`). Used by the address book and by checkout (Phase 5).
 */
export function AddressFields({
  value,
  onChange,
  invalid = [],
  idPrefix = "address",
  onQuote,
  messages,
}: {
  value: AddressFormValue;
  onChange: (v: AddressFormValue) => void;
  invalid?: readonly AddressField[];
  idPrefix?: string;
  onQuote?: (quote: ShippingQuoteResponse | null) => void;
  /** A more precise text for a flagged field (e.g. "this place is no longer available"). */
  messages?: Partial<Record<AddressField, string>>;
}) {
  const t = useTranslations("addressForm");
  const error = (f: AddressField) => (invalid.includes(f) ? (messages?.[f] ?? t(`errors.${f}`)) : undefined);
  const id = (f: AddressField) => `${idPrefix}-${f}`;
  const set = (patch: Partial<AddressFormValue>) => onChange({ ...value, ...patch });
  return (
    <div className="flex flex-col gap-4">
      <LocationPicker idPrefix={idPrefix} value={value} onChange={(loc: LocationValue) => set(loc)} invalid={invalid} messages={messages} onQuote={onQuote} />
      <Field id={id("landmark")} label={t("landmark")} help={t("landmarkHelp")} error={error("landmark")}>
        <Input {...fieldAria(id("landmark"), error("landmark"), true)} maxLength={200} value={value.landmark} onChange={(e) => set({ landmark: e.target.value })} />
      </Field>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field id={id("recipientName")} label={t("recipientName")} error={error("recipientName")}>
          <Input
            {...fieldAria(id("recipientName"), error("recipientName"))}
            autoComplete="name"
            maxLength={100}
            value={value.recipientName}
            onChange={(e) => set({ recipientName: e.target.value })}
          />
        </Field>
        <Field id={id("recipientPhone")} label={t("recipientPhone")} help={t("recipientPhoneHelp")} error={error("recipientPhone")}>
          <PhoneInput {...fieldAria(id("recipientPhone"), error("recipientPhone"), true)} value={value.phone} onChange={(phone) => set({ phone })} />
        </Field>
      </div>
    </div>
  );
}

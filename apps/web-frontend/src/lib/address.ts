// zod-free (checkout and the address book must not bundle zod): the rules of @repo/contracts addressSchema, checked
// in address.test.ts against the schema itself. The gateway validates again with the schema.
import type { AddressInput, AuthUser, SavedAddress } from "@repo/contracts";
import { EMPTY_LOCATION, type LocationValue, locName } from "./locations";
import { phoneDigits } from "./phone";

/** The address form: the location plus who receives the parcel. `phone` holds the 9 digits after +237 (U3). */
export interface AddressFormValue extends LocationValue {
  label: string;
  recipientName: string;
  phone: string;
  landmark: string;
  isDefault: boolean;
}

/** Field names as the API reports them in `issues[].path[0]`. */
export const ADDRESS_FIELDS = ["regionId", "divisionId", "cityId", "quarterText", "landmark", "recipientName", "recipientPhone", "label"] as const;
export type AddressField = (typeof ADDRESS_FIELDS)[number];

export const emptyAddress = (user?: Pick<AuthUser, "fullName" | "phone"> | null): AddressFormValue => ({
  ...EMPTY_LOCATION,
  label: "",
  recipientName: user?.fullName ?? "",
  phone: user ? phoneDigits(user.phone) : "",
  landmark: "",
  isDefault: false,
});

/** The fields that would be refused, in form order (empty = valid). */
export function addressErrors(v: AddressFormValue): AddressField[] {
  const len = (s: string) => s.trim().length;
  const bad: Record<AddressField, boolean> = {
    regionId: !v.regionId,
    divisionId: !v.divisionId,
    cityId: !v.cityId,
    quarterText: !v.quarterId && (len(v.quarterText) === 0 || len(v.quarterText) > 100),
    landmark: len(v.landmark) < 3 || len(v.landmark) > 200,
    recipientName: len(v.recipientName) === 0 || len(v.recipientName) > 100,
    recipientPhone: !/^\d{9}$/.test(v.phone),
    label: len(v.label) > 40,
  };
  return ADDRESS_FIELDS.filter((f) => bad[f]);
}

/** POST/PUT /me/addresses body. A picked quarter is sent by id only. */
export function toAddressBody(v: AddressFormValue): AddressInput {
  return {
    label: v.label.trim() || undefined,
    recipientName: v.recipientName.trim(),
    recipientPhone: `+237${v.phone}`,
    regionId: v.regionId,
    divisionId: v.divisionId,
    subdivisionId: v.subdivisionId || undefined,
    cityId: v.cityId,
    quarterId: v.quarterId || undefined,
    quarterText: v.quarterId ? undefined : v.quarterText.trim(),
    landmark: v.landmark.trim(),
    isDefault: v.isDefault,
  };
}

/** A saved address back into the form (edit, or "use a saved address" at checkout). */
export const fromSaved = (a: SavedAddress, locale: string): AddressFormValue => ({
  regionId: a.region.id,
  divisionId: a.division.id,
  subdivisionId: a.subdivision?.id ?? "",
  cityId: a.city.id,
  quarterId: a.quarter?.id ?? "",
  quarterText: a.quarter ? locName(a.quarter, locale) : (a.quarterText ?? ""),
  label: a.label ?? "",
  recipientName: a.recipientName,
  phone: phoneDigits(a.recipientPhone),
  landmark: a.landmark,
  isDefault: a.isDefault,
});

/** API field errors (`issues`) -> form fields; anything else stays a form-level error. */
export function issueFields(issues: readonly { path: readonly PropertyKey[] }[]): AddressField[] {
  const alias: Record<string, AddressField> = { quarterId: "quarterText", subdivisionId: "cityId" };
  const out = issues.map((i) => String(i.path[0])).map((p) => alias[p] ?? p);
  return ADDRESS_FIELDS.filter((f) => out.includes(f));
}

/** Why the service refused a place: text key `addressForm.errors.<why>`; "place" when the reason is not recognised. */
export type PlaceError = "unavailable" | "mismatch" | "place";
const PLACE_IDS = ["regionId", "divisionId", "subdivisionId", "cityId", "quarterId"];

const PLACE_CODES: Record<string, PlaceError> = { PLACE_UNAVAILABLE: "unavailable", PLACE_UNKNOWN: "unavailable", PLACE_MISMATCH: "mismatch" };

/**
 * A 400 on an address (POST/PUT /me/addresses, checkout) -> the fields to flag and, for each place the service refused,
 * why. The gateway sends zod `issues`; a service sends per-field codes in `fields` (D3) and "<field>: <reason>" in the
 * message, several joined by "; " (the field is taken from the prefix; the English reason is never read).
 * Empty `fields` = a form-level error.
 */
export function addressApiErrors(body: { message?: unknown; issues?: readonly { path: readonly PropertyKey[] }[]; fields?: Record<string, string> }): {
  fields: AddressField[];
  places: Partial<Record<AddressField, PlaceError>>;
} {
  if (body.issues?.length) return { fields: issueFields(body.issues), places: {} };
  const places: Partial<Record<AddressField, PlaceError>> = {};
  const raw: string[] = [];
  for (const part of (typeof body.message === "string" ? body.message : "").split("; ")) {
    const m = /^(\w+): ([\s\S]*)$/.exec(part);
    if (!m) continue;
    raw.push(m[1]);
  }
  for (const field of Object.keys(body.fields ?? {})) if (!raw.includes(field)) raw.push(field);
  for (const field of raw) {
    if (!PLACE_IDS.includes(field)) continue;
    const [f] = issueFields([{ path: [field] }]);
    places[f] ??= PLACE_CODES[body.fields?.[field] ?? ""] ?? "place";
  }
  return { fields: issueFields(raw.map((p) => ({ path: [p] }))), places };
}

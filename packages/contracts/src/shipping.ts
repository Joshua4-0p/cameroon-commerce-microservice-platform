import { z } from "zod";
import { fullNameSchema, phoneSchema } from "./auth";
import { BULK_RATE_LEVELS, CREATABLE_LOCATION_LEVELS, LOCATION_LEVELS, type LocationLevel } from "./constants";

// ---- Field rules ----

const idSchema = z.string().trim().min(1).max(64);
/** Empty select / cleared field ("" or null) = not given. */
const blankToUndefined = (v: unknown) => (v === "" || v === null ? undefined : v);
const optionalId = z.preprocess(blankToUndefined, idSchema.optional());
const optionalText = (max: number) =>
  z.preprocess(
    blankToUndefined,
    z
      .string()
      .trim()
      .max(max)
      .optional()
      .transform((s) => s || undefined),
  );
const locationNameSchema = z.string().trim().min(1).max(100);
export const shippingFeeXafSchema = z.int().min(0).max(1_000_000);
const etaDaysSchema = z.int().min(0).max(90);
const rateFields = { feeXaf: shippingFeeXafSchema, etaMinDays: etaDaysSchema, etaMaxDays: etaDaysSchema };
const etaInOrder = (v: { etaMinDays: number; etaMaxDays: number }) => v.etaMinDays <= v.etaMaxDays;
const etaIssue = { path: ["etaMaxDays"], message: "etaMaxDays must be at least etaMinDays" };

// ---- Public: cascading selects and quotes ----

/** GET /locations: no parentId = the root (Cameroun); `level` = every descendant of parentId at that level (e.g. all cities of a division). */
export const listLocationsQuerySchema = z
  .object({ parentId: optionalId, level: z.enum(LOCATION_LEVELS).optional() })
  .refine((v) => !v.level || v.parentId, { path: ["level"], message: "level needs parentId" });

/**
 * Where a parcel goes (S3). The deepest id given decides the shipping walk and every other id must lie on its path.
 * `quarterText` is the quarter typed when it is not in the tree; it is matched (case and accents ignored) against the
 * city's quarters, and falls back to the city when nothing matches. A picked `quarterId` wins over the text.
 */
export const addressLocationSchema = z
  .object({
    regionId: idSchema,
    divisionId: optionalId,
    subdivisionId: optionalId,
    cityId: optionalId,
    quarterId: optionalId,
    quarterText: optionalText(100),
  })
  .superRefine((v, ctx) => {
    const need = (field: string, missing: boolean) => {
      if (missing) ctx.addIssue({ code: "custom", path: [field], message: `${field} is required here` });
    };
    need("divisionId", !v.divisionId && !!(v.subdivisionId || v.cityId));
    need("cityId", !v.cityId && !!(v.quarterId || v.quarterText));
  });
export type AddressLocationInput = z.input<typeof addressLocationSchema>;

/** POST /shipping/quote (public, U4: fees before login). Works from the region onward, for a live quote while the form is filled. */
export const shippingQuoteSchema = addressLocationSchema;
export type ShippingQuoteInput = AddressLocationInput;

// ---- Address book (F07, G10, U3) ----

/** POST /me/addresses and PUT /me/addresses/:id (full replacement). `isDefault: true` makes it the default; false never unsets one. */
export const addressSchema = z
  .object({
    label: optionalText(40),
    recipientName: fullNameSchema,
    /** The person who receives the parcel; may differ from the payer's MoMo/OM number (G10). */
    recipientPhone: phoneSchema,
    regionId: idSchema,
    divisionId: idSchema,
    subdivisionId: optionalId,
    cityId: idSchema,
    quarterId: optionalId,
    quarterText: optionalText(100),
    landmark: z.string().trim().min(3, "Describe a landmark near the door").max(200),
    isDefault: z.boolean().default(false),
  })
  .refine((v) => v.quarterId || v.quarterText, { path: ["quarterText"], message: "Pick or type the quarter" });
export type AddressInput = z.input<typeof addressSchema>;

// ---- Admin: locations and rates (ADMIN only) ----

export const createLocationSchema = z.object({
  parentId: idSchema,
  level: z.enum(CREATABLE_LOCATION_LEVELS),
  name: locationNameSchema,
  nameEn: optionalText(100),
  sortOrder: z.int().min(0).max(100_000).optional(),
});
export type CreateLocationInput = z.input<typeof createLocationSchema>;

/** PATCH /admin/locations/:id. `nameEn: null` clears it; `isActive: false` hides the node from pickers and ignores its rate. */
export const updateLocationSchema = z
  .object({
    name: locationNameSchema.optional(),
    nameEn: z.preprocess((v) => (v === "" ? null : v), locationNameSchema.nullable().optional()),
    sortOrder: z.int().min(0).max(100_000).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Provide at least one field");
export type UpdateLocationInput = z.input<typeof updateLocationSchema>;

/** PUT /admin/shipping-rates: on any node, including the national default on the COUNTRY node (F08, G11). */
export const upsertShippingRateSchema = z
  .object({ locationId: idSchema, ...rateFields, isActive: z.boolean().default(true) })
  .refine(etaInOrder, etaIssue);
export type UpsertShippingRateInput = z.input<typeof upsertShippingRateSchema>;

/** POST /admin/shipping-rates/bulk: the same rate on every descendant of parentId at `level` ("all cities in this division"). */
export const bulkShippingRateSchema = z.object({ parentId: idSchema, level: z.enum(BULK_RATE_LEVELS), ...rateFields }).refine(etaInOrder, etaIssue);
export type BulkShippingRateInput = z.input<typeof bulkShippingRateSchema>;

// ---- Response shapes ----

/** Display name: `nameEn` in English when it exists, otherwise `name` (official / French). */
export interface LocationNode {
  id: string;
  name: string;
  nameEn?: string;
  level: LocationLevel;
  parentId?: string;
  isActive: boolean;
  sortOrder: number;
}
/** GET /locations and GET /locations/:id/path (root first). */
export interface LocationListResponse {
  items: LocationNode[];
}
export interface ShippingRateView {
  locationId: string;
  feeXaf: number;
  etaMinDays: number;
  etaMaxDays: number;
  isActive: boolean;
  updatedAt: string;
}
/** The rate a quote to the node would use: its own (`inherited: false`) or that of the nearest ancestor with an active rate. */
export interface EffectiveRateView {
  feeXaf: number;
  etaMinDays: number;
  etaMaxDays: number;
  locationId: string;
  level: LocationLevel;
  name: string;
  inherited: boolean;
}
export interface ShippingTreeNodeView {
  location: LocationNode;
  rate?: ShippingRateView;
  effective?: EffectiveRateView;
}
/** GET /admin/shipping-tree: every node (inactive included), parents before children, siblings in display order. */
export interface ShippingTreeResponse {
  nodes: ShippingTreeNodeView[];
}
/** POST /shipping/quote: "Livraison à Bonamoussadi : 1 000 FCFA, 1–2 jours" (F08). `matched` = the node whose rate applied. */
export interface ShippingQuoteResponse {
  feeXaf: number;
  etaMinDays: number;
  etaMaxDays: number;
  matched: LocationNode;
}
export interface BulkShippingRateResponse {
  count: number;
}
export interface SavedAddress {
  id: string;
  label?: string;
  recipientName: string;
  recipientPhone: string;
  region: LocationNode;
  division: LocationNode;
  subdivision?: LocationNode;
  city: LocationNode;
  quarter?: LocationNode;
  quarterText?: string;
  landmark: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface AddressListResponse {
  items: SavedAddress[];
}

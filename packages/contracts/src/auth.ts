import { z } from "zod";
import { type Locale, LOCALES, type Role, STAFF_ROLES } from "./constants";

// ---- Field rules ----

/**
 * Cameroon phone (U3): fixed +237 prefix + 9 digits. Accepts "6 71 23 45 67", "671234567",
 * "237671234567" or "+237 671 234 567"; always outputs E.164 ("+237671234567").
 */
export const phoneSchema = z
  .string()
  .transform((s) => s.replace(/[\s.-]/g, "").replace(/^(\+?237)(?=\d{9}$)/, ""))
  .pipe(z.string().regex(/^\d{9}$/, "Enter the 9 digits after +237"))
  .transform((d) => `+237${d}`);

export const emailSchema = z.string().trim().toLowerCase().pipe(z.email());
export const passwordSchema = z.string().min(8, "At least 8 characters").max(128);
export const fullNameSchema = z.string().trim().min(1).max(100);
export const localeSchema = z.enum(LOCALES);

/** Empty string from a form field means "no email". */
const optionalEmail = z.preprocess((v) => (v === "" || v === null ? undefined : v), emailSchema.optional());

// ---- Request bodies ----

export const registerSchema = z.object({
  phone: phoneSchema,
  email: optionalEmail,
  password: passwordSchema,
  fullName: fullNameSchema,
  locale: localeSchema.default("fr"),
});
export type RegisterInput = z.input<typeof registerSchema>;

/** identifier = phone (any accepted format, normalised to E.164) or email (lower-cased). */
export const loginSchema = z.object({
  identifier: z
    .string()
    .trim()
    .min(1)
    .transform((s) => {
      if (s.includes("@")) return s.toLowerCase();
      const phone = phoneSchema.safeParse(s);
      return phone.success ? phone.data : s;
    }),
  password: z.string().min(1).max(128),
});
export type LoginInput = z.input<typeof loginSchema>;

export const updateMeSchema = z.object({ locale: localeSchema });
export type UpdateMeInput = z.input<typeof updateMeSchema>;

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: passwordSchema,
});
export type ChangePasswordInput = z.input<typeof changePasswordSchema>;

export const inviteStaffSchema = z.object({
  phone: phoneSchema,
  email: optionalEmail,
  fullName: fullNameSchema,
  role: z.enum(STAFF_ROLES),
  locale: localeSchema.default("fr"),
});
export type InviteStaffInput = z.input<typeof inviteStaffSchema>;

/** A staff member's email: "" or null removes it. */
export const staffEmailSchema = z.preprocess((v) => (v === null ? "" : v), z.union([z.literal(""), emailSchema]));

/** PATCH /admin/staff/:id. email: "" or null removes it (where the staff member's admin emails go). */
export const updateStaffSchema = z
  .object({
    role: z.enum(STAFF_ROLES).optional(),
    isActive: z.boolean().optional(),
    email: staffEmailSchema.optional(),
  })
  .refine((v) => v.role !== undefined || v.isActive !== undefined || v.email !== undefined, "Provide role, isActive and/or email");
export type UpdateStaffInput = z.input<typeof updateStaffSchema>;

// ---- Response shapes ----

export interface AuthUser {
  id: string;
  phone: string;
  email?: string;
  fullName: string;
  role: Role;
  locale: Locale;
  isActive: boolean;
  /** true for invited staff until they replace their temporary password. */
  mustChangePassword: boolean;
}

/** Body of register, login, refresh, change-password, GET/PATCH /auth/me. */
export interface AuthUserResponse {
  user: AuthUser;
}
export interface StaffListResponse {
  items: AuthUser[];
}
/** POST /admin/staff: the temporary password is shown once to the inviting admin and never stored in clear. */
export interface InviteStaffResponse {
  user: AuthUser;
  temporaryPassword: string;
}
/** Error body for every 4xx/5xx. `error` is a stable code, e.g. "UNAUTHENTICATED", "CSRF_HEADER_MISSING". */
export interface ApiError {
  statusCode: number;
  message: string | string[];
  error: string;
  issues?: { path: (string | number)[]; message: string }[];
  /** D3: per-field codes, e.g. { cityId: "PLACE_UNAVAILABLE" }. */
  fields?: Record<string, string>;
  /** D3: the limit for CART_FULL / ADDRESS_BOOK_FULL. */
  max?: number;
}

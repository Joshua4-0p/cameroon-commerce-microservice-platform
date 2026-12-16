import { z } from "zod";
import { type BookFormat, CART_MAX_QUANTITY, type CartIssue, type OrderStatus } from "./constants";
import { addressSchema } from "./shipping";

// ---- Cart (F03): lines are editions; prices and stock always come from the catalogue, never from the client ----

const idSchema = z.string().trim().min(1).max(64);

/** POST /cart/items: adds `quantity` copies (default 1) to the line; the line never goes past CART_MAX_QUANTITY. */
export const addCartItemSchema = z.object({ variantId: idSchema, quantity: z.int().min(1).max(CART_MAX_QUANTITY).default(1) });
export type AddCartItemInput = z.input<typeof addCartItemSchema>;

/** PUT /cart/items/:variantId: sets the line's quantity; 0 removes it (as DELETE does). */
export const setCartItemSchema = z.object({ quantity: z.int().min(0).max(CART_MAX_QUANTITY) });
export type SetCartItemInput = z.input<typeof setCartItemSchema>;

export interface CartLineView {
  variantId: string;
  productId: string;
  slug: string;
  title: string;
  authors: string[];
  imageUrl?: string;
  format: BookFormat;
  language: string;
  isbn13: string;
  /** Current effective price of the edition (re-read on every cart read). */
  unitPriceXaf: number;
  quantity: number;
  lineTotalXaf: number;
  /** Copies that can be bought now. */
  available: number;
  issue?: CartIssue;
}
export interface CartView {
  items: CartLineView[];
  /** Lines still on sale (issue !== "UNAVAILABLE"). Delivery: POST /shipping/quote (public, U4). */
  subtotalXaf: number;
  itemCount: number;
}

// ---- Checkout and orders ----

/** Idempotency-Key header of POST /checkout. */
export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(16, "Send a fresh random Idempotency-Key (a UUID) per checkout attempt")
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/, "Letters, digits, - and _ only");

/**
 * POST /checkout (signed in): a saved address (`addressId`) or one typed at checkout (`address`, not saved: save it
 * first with POST /me/addresses when the customer asks). The cart, prices and delivery fee are read on the server.
 */
export const checkoutSchema = z
  .object({ addressId: idSchema.optional(), address: addressSchema.optional() })
  .refine((v) => !!v.addressId !== !!v.address, { path: ["addressId"], message: "Give either addressId or address" });
export type CheckoutInput = z.input<typeof checkoutSchema>;

/** GET /me/orders: newest first. */
export const listOrdersQuerySchema = z.object({
  page: z.coerce.number().pipe(z.int().min(1).max(10_000)).default(1),
  pageSize: z.coerce.number().pipe(z.int().min(1).max(50)).default(10),
});

export interface OrderItemView {
  variantId: string;
  productId: string;
  slug: string;
  title: string;
  format: BookFormat;
  language: string;
  isbn13: string;
  imageUrl?: string;
  unitPriceXaf: number;
  quantity: number;
  lineTotalXaf: number;
}
export interface OrderAddressView {
  recipientName: string;
  recipientPhone: string;
  region: string;
  division: string;
  subdivision?: string;
  city: string;
  quarter: string;
  landmark: string;
}
/** One entry of the status timeline (F04), oldest first. `fromStatus` is absent on the first one (order placed). */
export interface OrderStatusChangeView {
  fromStatus?: OrderStatus;
  toStatus: OrderStatus;
  reason?: string;
  at: string;
}
export interface OrderView {
  id: string;
  /** "CMD-00123": show it everywhere (U4). */
  number: string;
  userId: string;
  status: OrderStatus;
  items: OrderItemView[];
  subtotalXaf: number;
  shippingFeeXaf: number;
  totalXaf: number;
  address: OrderAddressView;
  etaMinDays: number;
  etaMaxDays: number;
  /** End of the payment window: the copies are reserved until then (while PENDING_PAYMENT). */
  expiresAt: string;
  createdAt: string;
  history: OrderStatusChangeView[];
}
export interface OrderPageResponse {
  items: OrderView[];
  total: number;
  page: number;
  pageSize: number;
}

/** 409 body of POST /checkout when copies ran out: `available` is what is left now (0 for an edition no longer sold). */
export interface InsufficientStockError {
  statusCode: 409;
  error: "INSUFFICIENT_STOCK";
  message: string;
  lines: { variantId: string; requested: number; available: number }[];
}

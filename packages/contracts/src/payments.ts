import { z } from "zod";
import { PAYMENT_CHANNELS, type PaymentChannel, type PaymentStatus } from "./constants";
import { phoneSchema } from "./auth";

/**
 * POST /me/orders/:id/payments (Idempotency-Key header: a fresh value per payment attempt, reused on retries).
 * `phone`: the payer's Mobile Money number, any Cameroon format (may differ from the account phone).
 */
export const initiatePaymentSchema = z.object({ channel: z.enum(PAYMENT_CHANNELS), phone: phoneSchema });
export type InitiatePaymentInput = z.input<typeof initiatePaymentSchema>;

export interface PaymentView {
  id: string;
  orderId: string;
  channel: PaymentChannel;
  status: PaymentStatus;
  /** The order total. */
  amountXaf: number;
  /** What the customer's phone is asked to pay: amountXaf, or the demo test amount when testMode (R5). */
  chargedXaf: number;
  /** Show "TEST MODE — {chargedXaf} FCFA will be charged". */
  testMode: boolean;
  payerPhone: string;
  /** Dial it when the phone prompt does not appear (F06). Absent until Campay answered. */
  ussdCode?: string;
  /** End of the wait: the countdown of the waiting screen. */
  expiresAt: string;
  createdAt: string;
  /** Why it FAILED (Campay's reason, in English), when known. */
  failureReason?: string;
  /** Money was taken but could not pay the order (paid too late with no copies left, or paid twice): the shop refunds it. */
  needsRefund: boolean;
  /**
   * The order is now PAID by this payment. SUCCESSFUL comes first and the order follows (a moment later, or after a
   * retry when order-service was down): show the success screen once orderPaid, the refund screen once needsRefund,
   * and keep polling ("confirming your order") while SUCCESSFUL with neither.
   */
  orderPaid: boolean;
}

/** GET /payments/options (public). */
export interface PaymentOptionsView {
  testMode: boolean;
  /** Charged instead of the order total while testMode. */
  testAmountXaf?: number;
}

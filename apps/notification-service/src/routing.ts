// What each event means for the staff (S6, F13) and for the customer's own /me socket. Pure: tested without I/O.
import {
  type DomainEvent,
  type EmailTopic,
  type Locale,
  type MeEvent,
  type NotificationType,
  type PaymentChannel,
  type StaffRole,
} from "@repo/contracts";

export interface StaffMember {
  id: string;
  role: string;
  locale: Locale;
  email?: string;
}

/** Default email choices when the user never saved any (EmailJS free plan: 200 emails a month, so opt-in except what an owner must not miss). */
export function emailDefaults(role: string): Record<EmailTopic, boolean> {
  return role === "ADMIN" ? { orders: false, payments: true, stock: true } : { orders: false, payments: false, stock: false };
}

const CHANNEL: Record<PaymentChannel, string> = { MTN_MOMO: "MTN MoMo", ORANGE_MONEY: "Orange Money" };
export const xaf = (n: number, l: Locale) => `${new Intl.NumberFormat(l === "fr" ? "fr-FR" : "en-US").format(n)} FCFA`;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export interface Planned {
  type: NotificationType;
  /** Unique per recipient: a redelivered (or re-sent) event adds nothing. */
  dedupeKey: string;
  /** Emailed to recipients who chose it (none: in-app only). */
  topic?: EmailTopic;
  /** Stored with the notification: the event's fields + an admin link. */
  data: Record<string, unknown> & { link: string };
  recipients: StaffMember[];
  text: (l: Locale) => { title: string; body: string };
}

const byRole = (staff: StaffMember[], roles: StaffRole[]) => staff.filter((s) => (roles as string[]).includes(s.role));

/** The admin notification an event raises, with its recipients; undefined when it raises none. */
export function plan(e: DomainEvent, staff: StaffMember[]): Planned | undefined {
  switch (e.type) {
    case "order.created": {
      const d = e.data;
      return {
        type: "ORDER_CREATED",
        dedupeKey: `order.created:${d.orderId}`,
        topic: "orders",
        data: { ...d, link: `/admin/orders/${d.orderId}` },
        recipients: byRole(staff, ["ADMIN", "SUPPORT_AGENT"]),
        text: (l) =>
          l === "fr"
            ? { title: `Nouvelle commande ${d.number}`, body: `${xaf(d.totalXaf, l)} · ${plural(d.itemCount, "article", "articles")} · en attente de paiement` }
            : { title: `New order ${d.number}`, body: `${xaf(d.totalXaf, l)} · ${plural(d.itemCount, "item", "items")} · awaiting payment` },
      };
    }
    case "payment.succeeded": {
      const d = e.data;
      const test = (l: Locale) => (d.chargedXaf !== d.amountXaf ? (l === "fr" ? ` (test : ${xaf(d.chargedXaf, l)} débités)` : ` (test: ${xaf(d.chargedXaf, l)} charged)`) : "");
      return {
        type: "PAYMENT_SUCCEEDED",
        dedupeKey: `payment.succeeded:${d.paymentId}`,
        topic: "payments",
        data: { ...d, link: `/admin/orders/${d.orderId}` },
        recipients: byRole(staff, ["ADMIN", "SUPPORT_AGENT"]),
        text: (l) =>
          l === "fr"
            ? { title: `Paiement reçu · ${d.orderNumber}`, body: `${xaf(d.amountXaf, l)} par ${CHANNEL[d.channel]}${test(l)}` }
            : { title: `Payment received · ${d.orderNumber}`, body: `${xaf(d.amountXaf, l)} via ${CHANNEL[d.channel]}${test(l)}` },
      };
    }
    case "payment.failed": {
      const d = e.data;
      if (d.needsRefund) return refund(staff, { ...d, number: d.orderNumber });
      return {
        type: "PAYMENT_FAILED",
        dedupeKey: `payment.failed:${d.paymentId}`,
        data: { ...d, link: `/admin/orders/${d.orderId}` },
        recipients: byRole(staff, ["ADMIN"]),
        text: (l) => {
          const why = d.status === "EXPIRED" ? (l === "fr" ? "non approuvé à temps" : "not approved in time") : d.reason;
          return l === "fr"
            ? { title: `Paiement échoué · ${d.orderNumber}`, body: `${CHANNEL[d.channel]} : ${why}` }
            : { title: `Payment failed · ${d.orderNumber}`, body: `${CHANNEL[d.channel]}: ${why}` };
        },
      };
    }
    case "order.payment_rejected":
      return refund(staff, { ...e.data, reason: `${e.data.error}: ${e.data.reason}` });
    case "stock.low":
    case "stock.out": {
      const d = e.data;
      const out = e.type === "stock.out";
      return {
        type: out ? "OUT_OF_STOCK" : "LOW_STOCK",
        // At most one per edition, level and day: a level that flaps does not flood the bell.
        dedupeKey: `${e.type}:${d.variantId}:${e.occurredAt.slice(0, 10)}`,
        topic: "stock",
        data: { ...d, link: `/admin/inventory?q=${d.isbn13}` },
        recipients: byRole(staff, ["ADMIN", "INVENTORY_MANAGER"]),
        text: (l) =>
          out
            ? l === "fr"
              ? { title: `Rupture de stock : ${d.title}`, body: `Plus aucun exemplaire disponible · ISBN ${d.isbn13}` }
              : { title: `Out of stock: ${d.title}`, body: `No copies available · ISBN ${d.isbn13}` }
            : l === "fr"
              ? { title: `Stock bas : ${d.title}`, body: `${plural(d.available, "exemplaire disponible", "exemplaires disponibles")} (seuil ${d.lowStockThreshold}) · ISBN ${d.isbn13}` }
              : { title: `Low stock: ${d.title}`, body: `${d.available} available (threshold ${d.lowStockThreshold}) · ISBN ${d.isbn13}` },
      };
    }
    case "import.completed": {
      const d = e.data;
      if (d.dryRun) return undefined; // a check: its author is watching the import page
      return {
        type: "BULK_IMPORT_DONE",
        dedupeKey: `import.completed:${d.jobId}`,
        data: { ...d, link: "/admin/imports" },
        recipients: staff.filter((s) => s.id === d.actorId),
        text: (l) =>
          d.status === "FAILED"
            ? l === "fr"
              ? { title: "Import échoué", body: d.error ?? "" }
              : { title: "Import failed", body: d.error ?? "" }
            : l === "fr"
              ? { title: "Import terminé", body: `${d.createdRows} créée(s), ${d.updatedRows} mise(s) à jour, ${plural(d.failedRows, "ligne en erreur", "lignes en erreur")}` }
              : { title: "Import finished", body: `${d.createdRows} created, ${d.updatedRows} updated, ${plural(d.failedRows, "row", "rows")} with errors` },
      };
    }
    default:
      return undefined;
  }
}

/** Money taken that will not pay its order (G5): the admins refund it by hand until F29. */
function refund(staff: StaffMember[], d: { paymentId: string; orderId: string; number: string; reason: string }): Planned {
  return {
    type: "REFUND_NEEDED",
    dedupeKey: `refund:${d.paymentId}`,
    topic: "payments",
    data: { ...d, link: `/admin/orders/${d.orderId}` },
    recipients: byRole(staff, ["ADMIN"]),
    text: (l) =>
      l === "fr"
        ? { title: `Remboursement à faire · ${d.number}`, body: `Paiement encaissé qui ne paie pas la commande : ${d.reason}` }
        : { title: `Refund needed · ${d.number}`, body: `Payment taken that does not pay the order: ${d.reason}` },
  };
}

/** The customer's own update for /me (every attempt of every order of theirs), or undefined. */
export function mePush(e: DomainEvent): { recipientId: string; event: MeEvent; data: object } | undefined {
  switch (e.type) {
    case "order.status_changed": {
      const d = e.data;
      return { recipientId: d.userId, event: e.type, data: { orderId: d.orderId, number: d.number, from: d.from, to: d.to, paymentId: d.paymentId } };
    }
    case "payment.succeeded":
    case "payment.failed": {
      const d = e.data;
      const data = { paymentId: d.paymentId, orderId: d.orderId, orderNumber: d.orderNumber, channel: d.channel, ...(e.type === "payment.failed" ? { status: e.data.status, needsRefund: e.data.needsRefund } : {}) };
      return { recipientId: d.userId, event: e.type, data };
    }
    default:
      return undefined;
  }
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The one generic email (EmailJS template: to_email, subject, {{{message}}}), in the recipient's language. Every value is escaped. */
export function emailHtml(l: Locale, t: { title: string; body: string }, link: string, webUrl: string) {
  const [cta, why] =
    l === "fr"
      ? ["Ouvrir dans l'administration", "Vous recevez cet e-mail selon vos préférences de notification (Administration > Notifications)."]
      : ["Open in the admin", "You get this email because of your notification preferences (Admin > Notifications)."];
  return `<div style="font-family:Inter,Arial,sans-serif;color:#0A0A0A;max-width:560px">
<h2 style="font-size:18px;margin:0 0 8px">${esc(t.title)}</h2>
<p style="margin:0 0 16px">${esc(t.body)}</p>
<p style="margin:0 0 24px"><a href="${esc(webUrl + link)}" style="color:#A84D02">${cta}</a></p>
<p style="font-size:12px;color:#737373;margin:0">${why}</p>
</div>`;
}

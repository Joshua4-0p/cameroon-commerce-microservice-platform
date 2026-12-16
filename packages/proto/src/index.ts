import { join } from "node:path";

export * as auth from "./generated/auth.js";
export * as product from "./generated/product.js";
export * as order from "./generated/order.js";
export * as payment from "./generated/payment.js";
export * as chat from "./generated/chat.js";
export * as notification from "./generated/notification.js";

export type ProtoName = "auth" | "product" | "order" | "payment" | "chat" | "notification";

/** Absolute path to a .proto file, resolved from the installed package (works in Docker too). */
export const protoPath = (name: ProtoName): string => join(__dirname, "..", "protos", `${name}.proto`);

/**
 * gRPC trailing-metadata key of an error's structured details: a JSON object the gateway merges into the HTTP error
 * body, e.g. {"error":"INSUFFICIENT_STOCK","lines":[...]}. Services that forward another service's error keep it.
 */
export const ERROR_DETAILS_KEY = "error-details";

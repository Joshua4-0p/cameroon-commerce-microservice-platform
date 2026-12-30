// REST payload schemas shared by the Next.js forms and the gateway (plan §2 "Contracts").
// One zod instance for both sides; schemas are added per phase, next to the feature that needs them.
export { z } from "zod";
export * from "./constants";
export * from "./auth";
export * from "./catalog";
export * from "./inventory";
export * from "./shipping";
export * from "./orders";
export * from "./payments";
export * from "./events";
export * from "./notifications";
export * from "./chat";
export * from "./admin";

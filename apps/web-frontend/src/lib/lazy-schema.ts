import type { z } from "@repo/contracts";
import type { FieldValues, Resolver } from "react-hook-form";

type Contracts = typeof import("@/lib/form-schemas");

/**
 * U1: zod (~30 KB gz) and the shared schemas are fetched on the first validation (or on `preloadSchemas`, e.g. when
 * the form gets focus), not with the page. The schemas stay the gateway's own (§2, one source of truth).
 */
export const preloadSchemas = (): Promise<Contracts> => import("@/lib/form-schemas");

/** react-hook-form resolver for a shared schema, loaded lazily: `lazyResolver((c) => c.loginSchema)`. */
export function lazyResolver<S extends z.ZodType<FieldValues, FieldValues>>(pick: (c: Contracts) => S): Resolver<z.input<S>, unknown, z.output<S>> {
  let resolve: Resolver<z.input<S>, unknown, z.output<S>> | undefined;
  return async (values, context, options) => {
    if (!resolve) {
      const [{ zodResolver }, c] = await Promise.all([import("@hookform/resolvers/zod"), preloadSchemas()]);
      resolve = zodResolver(pick(c)) as unknown as Resolver<z.input<S>, unknown, z.output<S>>;
    }
    return resolve(values, context, options);
  };
}

import { BadRequestException, type PipeTransform } from "@nestjs/common";
import type { z } from "@repo/contracts";

/** `@Body(new ZodPipe(schema))`: 400 with per-field issues, otherwise the parsed (normalised) value. */
export class ZodPipe<S extends z.ZodType> implements PipeTransform<unknown, z.output<S>> {
  constructor(private readonly schema: S) {}

  transform(value: unknown): z.output<S> {
    const r = this.schema.safeParse(value);
    if (r.success) return r.data;
    throw new BadRequestException({
      statusCode: 400,
      message: "Validation failed",
      error: "INVALID_ARGUMENT",
      issues: r.error.issues.map((i) => ({ path: i.path, message: i.message })),
    });
  }
}

import { describe, expect, it } from "vitest";
import { EXIT_RATES, seedRates } from "./seed-locations";

describe("location seed rates", () => {
  it("production gets the national default only (3 000 FCFA); dev keeps the Phase 4 demo rates", () => {
    expect(seedRates("production")).toEqual([{ path: [], feeXaf: 3000, etaMinDays: 3, etaMaxDays: 7 }]);
    expect(seedRates("development")).toEqual(EXIT_RATES);
    expect(seedRates(undefined)).toHaveLength(3);
  });
});

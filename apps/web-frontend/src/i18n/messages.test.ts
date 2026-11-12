import { expect, it } from "vitest";
import en from "../../messages/en.json";
import fr from "../../messages/fr.json";

const keys = (o: object, p = ""): string[] =>
  Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? keys(v, `${p}${k}.`) : [`${p}${k}`]));

it("FR and EN message files have the same keys (F01)", () => {
  expect(keys(en).sort()).toEqual(keys(fr).sort());
});

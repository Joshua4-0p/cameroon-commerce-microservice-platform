import { expect, it } from "vitest";
import en from "../../messages/en.json";
import fr from "../../messages/fr.json";

const keys = (o: object, p = ""): string[] =>
  Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" ? keys(v, `${p}${k}.`) : [`${p}${k}`]));

it("FR and EN message files have the same keys (F01)", () => {
  expect(keys(en).sort()).toEqual(keys(fr).sort());
});

it("client components outside /admin only use namespaces the root layout sends (SHOP_NAMESPACES)", async () => {
  const { readdirSync, readFileSync, statSync } = await import("node:fs");
  const { join } = await import("node:path");
  const { SHOP_NAMESPACES } = await import("./client-messages");
  const files = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : [join(d, f)]));
  const src = join(__dirname, "..");
  const used = new Set<string>();
  for (const f of files(src)) {
    if (!/\.tsx?$/.test(f) || /\.test\./.test(f) || /[\\/]admin[\\/]/.test(f.slice(src.length))) continue;
    const code = readFileSync(f, "utf8");
    if (!code.startsWith('"use client"')) continue;
    for (const m of code.matchAll(/useTranslations\("([a-zA-Z]+)/g)) used.add(m[1]);
  }
  // confirm-dialog.tsx lives under components/admin but the account address book uses it too
  expect([...used].filter((n) => !(SHOP_NAMESPACES as readonly string[]).includes(n))).toEqual([]);
});

it("every page sets its own document title (WCAG 2.4.2), from a message that exists", async () => {
  const { readdirSync, readFileSync, statSync } = await import("node:fs");
  const { join } = await import("node:path");
  const files = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? files(join(d, f)) : [join(d, f)]));
  const has = (path: string) => path.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], en) !== undefined;
  const pages = files(join(__dirname, "../app")).filter((f) => /[\\/]page\.tsx$/.test(f));
  const untitled = pages.filter((f) => !/export (async function generateMetadata|const (generateMetadata|metadata) =)/.test(readFileSync(f, "utf8")));
  expect(untitled).toEqual([]);
  const missing = pages.flatMap((f) => [...readFileSync(f, "utf8").matchAll(/title: \(await getTranslations\("(\w+)"\)\)\("(\w+)"\)/g)].map((m) => `${m[1]}.${m[2]}`)).filter((k) => !has(k));
  expect(missing).toEqual([]);
});

import { describe, expect, it } from "vitest";
import { leavesPage } from "./utils";

// Unsaved-changes guard (admin SaveBar): which clicks would take the admin off a page with a draft.
const link = (attrs: Record<string, string> = {}) => ({ closest: (s: string) => (s === "a[href]" ? { getAttribute: (k: string) => attrs[k] ?? null } : null) });
const click = (target: unknown, mods: Partial<Record<"button" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey", number | boolean>> = {}) =>
  ({ button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, target, ...mods }) as Parameters<typeof leavesPage>[0];

describe("leavesPage", () => {
  it("a plain click on a link (back arrow, sidebar, row title) leaves the page", () => {
    expect(leavesPage(click(link()))).toBe(true);
  });
  it("new tab or window, other buttons, non-links and target=_blank do not", () => {
    expect(leavesPage(click(link(), { ctrlKey: true }))).toBe(false);
    expect(leavesPage(click(link(), { metaKey: true }))).toBe(false);
    expect(leavesPage(click(link(), { shiftKey: true }))).toBe(false);
    expect(leavesPage(click(link(), { button: 1 }))).toBe(false);
    expect(leavesPage(click(link({ target: "_blank" })))).toBe(false);
    expect(leavesPage(click({ closest: () => null }))).toBe(false);
    expect(leavesPage(click(null))).toBe(false);
  });
});

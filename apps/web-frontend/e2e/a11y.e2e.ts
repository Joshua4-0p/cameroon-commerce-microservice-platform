// T10b accessibility E2E: axe (WCAG 2.1 A/AA rules) on the main storefront, account, checkout and admin pages, plus
// keyboard paths (cart drawer, sign-in, chat, an admin dialog). Fails on "serious" and "critical" violations; the others
// are printed. Same running stack as checkout.e2e.ts (no payment here). Creates one "E2E Playwright a11y …" customer:
//   pnpm --filter web-frontend e2e:cleanup    afterwards (removes it)
// The admin part needs SEED_ADMIN_PHONE / SEED_ADMIN_PASSWORD (repo-root .env, or the environment); skipped without.
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

const BLOCKING = new Set(["serious", "critical"]);

/** axe on the current page; returns the blocking violations (printed with their nodes) so one test can check many pages. */
async function axe(page: Page, label: string) {
  await page.waitForLoadState("networkidle").catch(() => undefined); // streamed sections; a socket can keep it busy
  await expect(page.locator('[role="status"][aria-label]').filter({ visible: true })).toHaveCount(0, { timeout: 45_000 }); // loading placeholders gone
  const { violations } = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  for (const v of violations)
    console.log(`[axe] ${label}: ${v.impact} ${v.id} (${v.nodes.length}) ${v.help}\n${v.nodes.slice(0, 3).map((n) => `    ${n.target.join(" ")}`).join("\n")}`);
  return violations.filter((v) => BLOCKING.has(v.impact ?? "")).map((v) => `${label}: ${v.id} × ${v.nodes.length}`);
}

const API = process.env.E2E_API_URL ?? "http://localhost:8080/api";

/** A book in stock, from the API (retried: the home page leaves out a section whose data timed out). */
async function bookPath(page: Page) {
  for (let i = 0; i < 5; i++) {
    const r = await page.request.get(`${API}/products?pageSize=24`, { timeout: 45_000 }).catch(() => null);
    if (!r?.ok()) continue;
    const items = (await r.json()).items as { slug: string; variants: { isActive: boolean; stockAvailable: number }[] }[];
    const book = items.find((b) => b.variants.some((v) => v.isActive && v.stockAvailable > 3)) ?? items[0];
    if (book) return `/p/${book.slug}`;
  }
  throw new Error("no book from the API");
}

async function firstHref(page: Page, selector: string) {
  await page.locator(selector).first().waitFor();
  return (await page.locator(selector).first().getAttribute("href"))!;
}

test("storefront pages and keyboard paths", async ({ page }) => {
  test.setTimeout(400_000);
  const failures: string[] = [];
  await page.goto("/");
  failures.push(...(await axe(page, "home")));
  const product = await bookPath(page);
  const category = await firstHref(page, 'main a[href^="/c/"]');
  for (const [label, path] of [
    ["categories", "/categories"],
    ["category", category],
    ["product", product],
    ["search", "/search?q=le"],
    ["sales", "/sales"],
    ["privacy", "/privacy"],
    ["sign-in", "/sign-in"],
    ["sign-up", "/sign-up"],
  ]) {
    await page.goto(path);
    failures.push(...(await axe(page, label)));
  }

  // Keyboard: on a book page, Add to cart with Enter opens the drawer with focus inside; Escape closes it and gives
  // the focus back to the button.
  await page.goto(product);
  const add = page.getByRole("button", { name: "Ajouter au panier" });
  if (await add.isEnabled()) {
    await add.focus();
    await page.keyboard.press("Enter");
    const drawer = page.getByRole("dialog", { name: /^Panier/ });
    await expect(drawer).toBeVisible();
    await expect.poll(() => drawer.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    failures.push(...(await axe(page, "cart drawer")));
    await page.keyboard.press("Escape");
    await expect(drawer).toBeHidden();
    await expect(add).toBeFocused();
    await page.goto("/cart");
    failures.push(...(await axe(page, "cart")));
  }

  // Keyboard: the first Tab stop is a visible "skip to content" link with a focus ring; Enter moves to <main>; the
  // next Tab stop (the announcement bar's link) has a ring too.
  await page.goto("/");
  await page.keyboard.press("Tab");
  const skip = page.getByRole("link", { name: "Aller au contenu" });
  await expect(skip).toBeFocused();
  await expect(skip).toBeInViewport();
  const ring = () => page.evaluate(() => getComputedStyle(document.activeElement!).boxShadow !== "none");
  expect(await ring(), "focus ring on the skip link").toBe(true);
  await page.keyboard.press("Tab");
  expect(await ring(), "focus ring on the next stop").toBe(true);
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(page.locator("main#content")).toBeFocused();

  expect(failures, failures.join("\n")).toEqual([]);
});

test("account, checkout and chat for a signed-in customer (keyboard sign-up)", async ({ page }) => {
  test.setTimeout(400_000);
  const failures: string[] = [];
  const stamp = String(Date.now());

  // Sign up with the keyboard only: Tab between the fields, Enter submits.
  await page.goto("/sign-up");
  await page.getByRole("textbox", { name: "Nom complet" }).focus();
  await page.keyboard.type(`E2E Playwright a11y ${stamp}`);
  await page.keyboard.press("Tab");
  await page.keyboard.type(`69${stamp.slice(-7)}`);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("textbox", { name: /^E-mail/ })).toBeFocused(); // optional, left empty
  await page.keyboard.press("Tab");
  await expect(page.getByRole("textbox", { name: "Mot de passe" })).toBeFocused();
  await page.keyboard.type(`e2e-${stamp}`);
  await page.keyboard.press("Enter");
  await expect(page).not.toHaveURL(/sign-up/, { timeout: 60_000 });

  for (const [label, path] of [
    ["account", "/account"],
    ["orders", "/account/orders"],
    ["addresses", "/account/addresses"],
    ["messages", "/account/messages"],
  ]) {
    await page.goto(path);
    failures.push(...(await axe(page, label)));
  }

  // The chat panel opens from a book's "Chat with us" with Enter and takes the focus; Escape folds it and gives the
  // focus back to the button.
  const book = await bookPath(page);
  await page.goto(book);
  const chat = page.locator("#content").getByRole("button", { name: "Discuter avec nous" }); // the footer has one too (U4)
  await chat.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: "Discussion avec la librairie" });
  await expect(panel).toBeVisible();
  await expect.poll(() => panel.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  failures.push(...(await axe(page, "chat panel")));
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(chat).toBeFocused();

  // Checkout with one book in the cart: the address step.
  await page.goto(book);
  const add = page.getByRole("button", { name: "Ajouter au panier" });
  if (await add.isEnabled()) {
    await add.click();
    await expect(page.getByRole("dialog", { name: /^Panier/ })).toBeVisible();
    await page.goto("/checkout");
    await expect(page.getByRole("heading", { name: "Commande", level: 1 })).toBeVisible();
    failures.push(...(await axe(page, "checkout")));
  }

  expect(failures, failures.join("\n")).toEqual([]);
});

test("admin pages and a dialog (seeded admin)", async ({ browser }) => {
  test.setTimeout(600_000);
  try {
    process.loadEnvFile(`${__dirname}/../../../.env`);
  } catch {
    // env injected
  }
  const phone = process.env.SEED_ADMIN_PHONE?.replace(/\D/g, "").slice(-9);
  const password = process.env.SEED_ADMIN_PASSWORD;
  test.skip(!phone || !password, "no SEED_ADMIN_PHONE / SEED_ADMIN_PASSWORD");
  const page = await (await browser.newContext()).newPage();
  await page.goto("/sign-in?next=%2Fadmin");
  await page.getByRole("textbox", { name: "Numéro de téléphone" }).fill(phone!);
  await page.getByRole("textbox", { name: "Mot de passe" }).fill(password!);
  await page.getByRole("button", { name: "Se connecter" }).click();
  await expect(page).toHaveURL(/\/admin$/, { timeout: 60_000 });

  const failures: string[] = [];
  for (const path of [
    "/admin",
    "/admin/orders",
    "/admin/customers",
    "/admin/products",
    "/admin/products/new",
    "/admin/categories",
    "/admin/inventory",
    "/admin/imports",
    "/admin/shipping",
    "/admin/support",
    "/admin/notifications",
    "/admin/staff",
    "/admin/audit",
  ]) {
    await page.goto(path);
    failures.push(...(await axe(page, path)));
  }

  // An order's details page, reached from the list with the keyboard (focus the first row's link, Enter).
  await page.goto("/admin/orders");
  const row = page.locator('main table a[href^="/admin/orders/"]').first();
  if (await row.count()) {
    await row.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/admin\/orders\/[\w-]+$/);
    failures.push(...(await axe(page, "/admin/orders/[id]")));
  }

  // A sheet dialog: "Add category" opens with the focus inside; Escape closes it and gives the focus back.
  await page.goto("/admin/categories");
  const addCat = page.getByRole("button", { name: /Ajouter une catégorie/ }).first();
  if (await addCat.count()) {
    await addCat.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect.poll(() => dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
    failures.push(...(await axe(page, "category sheet")));
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(addCat).toBeFocused();
  }

  expect(failures, failures.join("\n")).toEqual([]);
});

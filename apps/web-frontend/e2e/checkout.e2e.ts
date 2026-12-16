// Phase 5 E2E: browse -> cart -> checkout, against a running stack (auth, product, order services, gateway, Next).
//   pnpm --filter web-frontend e2e            (E2E_BASE_URL, default http://localhost:3000)
//   pnpm --filter web-frontend e2e:cleanup    (removes the "E2E Playwright …" customers, their orders and reservations)
// The order is left PENDING_PAYMENT: its copies are reserved until the payment window ends, then the sweepers put
// them back. The cleanup ends that window at once, waits for the sweepers, then deletes the test rows.
import { expect, type Page, test } from "@playwright/test";
import { formatXaf } from "../src/lib/format";

const money = (n: number) => formatXaf(n);

/** A book from the home page that can be added (in stock, not "only N left", so the test does not trip a low-stock alert). */
async function openBookFromHome(page: Page) {
  await page.goto("/");
  await page.locator('main a[href^="/p/"]').first().waitFor(); // the carousels stream in
  const hrefs = await page.locator('main a[href^="/p/"]').evaluateAll((as) => [...new Set(as.map((a) => a.getAttribute("href")!))]);
  expect(hrefs.length).toBeGreaterThan(0);
  for (const [i, href] of hrefs.slice(0, 20).entries()) {
    if (i === 0) await page.locator(`main a[href="${href}"]`).first().click();
    else await page.goto(href);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    if ((await page.getByRole("button", { name: "Ajouter au panier" }).isEnabled()) && (await page.getByText("En stock", { exact: true }).count()) > 0) return;
  }
  throw new Error("no book in stock on the home page");
}

test("browse -> cart with a delivery estimate before sign-in -> checkout -> order awaiting payment", async ({ page }) => {
  const stamp = String(Date.now());
  const phone = `69${stamp.slice(-7)}`; // unique 9-digit Cameroon number

  // 1. Browse: home -> a book -> pick an edition (another in-stock chip when there is one)
  await openBookFromHome(page);
  const title = (await page.getByRole("heading", { level: 1 }).textContent())!.trim();
  const other = page.locator('fieldset button[aria-pressed="false"]:not([disabled])').first();
  if (await other.count()) await other.click();
  if (!(await page.getByText("En stock", { exact: true }).count())) await page.locator('fieldset button[aria-pressed="false"]:not([disabled])').first().click();
  const priceText = (await page.locator("p[aria-live=polite]").filter({ hasText: "FCFA" }).first().textContent())!;
  const price = Number(priceText.replace(/\D/g, ""));
  expect(price).toBeGreaterThan(0);

  // 2. Add to cart: the drawer opens with the line; the header count follows
  await page.getByRole("button", { name: "Ajouter au panier" }).click();
  const drawer = page.getByRole("dialog", { name: "Panier (1)" });
  await expect(drawer.getByRole("link", { name: title }).first()).toBeVisible();
  await expect(page.getByRole("link", { name: "Panier, 1 article", includeHidden: true }).first()).toBeAttached(); // behind the modal drawer

  // 3. Cart page before sign-in: the line, then the delivery fee and total once a city is chosen (U4)
  await drawer.getByRole("link", { name: "Voir le panier" }).click();
  await expect(page).toHaveURL(/\/cart$/);
  await expect(page.getByRole("heading", { name: "Panier", level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: "Articles du panier" }).getByRole("link", { name: title })).toBeVisible();
  await expect(page.getByText("Total hors livraison")).toBeVisible();
  await page.getByRole("button", { name: "Choisir ma ville" }).click();
  const picker = page.getByRole("dialog", { name: "Où livrer ?" });
  await picker.getByLabel("Région").selectOption({ label: "Littoral" });
  await picker.getByLabel("Département").selectOption({ label: "Wouri" });
  await picker.getByLabel("Ville").selectOption({ label: "Douala" });
  await picker.getByLabel("Quartier (facultatif)").fill("Bonamoussadi");
  await expect(picker.getByText(`Livraison à Bonamoussadi : ${money(1000)}`)).toBeVisible();
  await picker.getByRole("button", { name: "Utiliser ce lieu" }).click();
  const summary = page.getByRole("region", { name: "Récapitulatif" });
  await expect(summary.getByText(`Livraison à Bonamoussadi : ${money(1000)}`)).toBeVisible();
  await expect(summary.getByText(money(price + 1000))).toBeVisible();
  await expect(summary.getByText("Total estimé")).toBeVisible();

  // 4. Checkout -> sign-in with the return URL -> sign up a fresh customer -> back to checkout (guest cart merged)
  await summary.getByRole("link", { name: "Commander" }).click();
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fcheckout$/);
  await page.getByRole("link", { name: "Créer un compte" }).click();
  await expect(page).toHaveURL(/\/sign-up\?next=%2Fcheckout$/);
  await expect(page.getByRole("heading", { name: "Créer un compte" })).toBeVisible();
  // getByRole skips the hidden sign-in form (Next keeps the previous page mounted, hidden, for back navigation)
  await page.getByRole("textbox", { name: "Nom complet" }).fill(`E2E Playwright ${stamp}`);
  await page.getByRole("textbox", { name: "Numéro de téléphone" }).fill(phone);
  await page.getByRole("textbox", { name: "Mot de passe" }).fill(`e2e-${stamp}`);
  await page.getByRole("button", { name: "Créer mon compte" }).click();
  await expect(page).toHaveURL(/\/checkout$/);
  await expect(page.getByRole("heading", { name: "Commande", level: 1 })).toBeVisible();

  // 5. Address step: new customer, the chosen place is prefilled (Douala / Bonamoussadi); add the landmark
  await expect(page.getByLabel("Quartier", { exact: true })).toHaveValue("Bonamoussadi");
  await page.getByLabel("Repère").fill("Face à la pharmacie, portail bleu");
  await page.getByRole("button", { name: "Continuer" }).click();

  // 6. Review: subtotal + 1 000 FCFA delivery + total, then Pay
  const order = page.getByRole("region", { name: "Récapitulatif de la commande" });
  await expect(order.getByText(title)).toBeVisible();
  await expect(order.locator("dd").nth(0)).toHaveText(money(price));
  await expect(order.locator("dd").nth(1)).toHaveText(money(1000));
  await expect(order.locator("dd").nth(2)).toHaveText(money(price + 1000));
  await expect(page.getByText("Repère : Face à la pharmacie, portail bleu")).toBeVisible();
  await page.getByRole("button", { name: `Payer ${money(price + 1000)}` }).click();

  // 7. The order page: number, PENDING_PAYMENT, books reserved until the end of the payment window
  await expect(page).toHaveURL(/\/account\/orders\/[\w-]+\?placed=1$/);
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText(/^Commande CMD-\d{5,}$/);
  await expect(page.getByText("Paiement en attente", { exact: true })).toBeVisible();
  await expect(page.getByText(/vos livres sont réservés jusqu'à \d{2}:\d{2}/)).toBeVisible();
  await expect(page.getByText(money(price + 1000)).first()).toBeVisible();
  console.log(`order ${await heading.textContent()} for +237${phone}`);
});

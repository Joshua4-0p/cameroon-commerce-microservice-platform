// Phases 5-7 E2E: browse -> cart -> checkout -> pay by Mobile Money -> PAID, against a running stack (auth, product,
// order, payment, notification services, gateway, Next; RabbitMQ). With the seeded admin's credentials (SEED_ADMIN_PHONE
// and SEED_ADMIN_PASSWORD, read from the repo-root .env) an admin tab is open the whole time: it must get the new-order
// toast and, within 2 s of the payment being committed (Campay's signed webhook answered 200), the payment toast (the
// Phase 7 Exit); then the bell and the notification centre are checked.
//   pnpm --filter web-frontend e2e            (E2E_BASE_URL, default http://localhost:3000)
//   pnpm --filter web-frontend e2e:cleanup    (removes the "E2E Playwright …" customers, their orders, payments and
//                                              reservations, and puts the copies the test bought back on hand)
// Payments go to a FAKE Campay that this spec serves on 127.0.0.1:${E2E_CAMPAY_PORT:-9911}: start payment-service with
//   CAMPAY_BASE_URL=http://127.0.0.1:9911/api CAMPAY_PERMANENT_TOKEN=e2e CAMPAY_WEBHOOK_KEY=e2e CAMPAY_TEST_AMOUNT_XAF=25
// The spec plays the customer's phone: it declines or approves each prompt in the fake; payment-service's poller brings
// the decline, and the approval comes with a webhook signed with the same key. Never point it at the real Campay.
import { createHmac, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { formatXaf } from "../src/lib/format";

/** Fake Campay: POST /api/collect/ opens a PENDING transaction; GET /api/transaction/<ref>/ returns it. */
const campay = {
  txs: [] as { reference: string; status: "PENDING" | "SUCCESSFUL" | "FAILED"; amount: string; currency: string; from: string; external_reference: string; reason?: string }[],
  server: undefined as Server | undefined,
  /** The phone's answer to the latest prompt. */
  answer(status: "SUCCESSFUL" | "FAILED") {
    const tx = campay.txs.at(-1)!;
    Object.assign(tx, { status, reason: status === "FAILED" ? "Customer declined" : undefined });
    return tx;
  },
};
test.beforeAll(async () => {
  campay.server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const send = (code: number, o: unknown) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(o));
      if (req.method === "POST" && req.url === "/api/collect/") {
        const b = JSON.parse(raw);
        const tx = { reference: randomUUID(), status: "PENDING" as const, amount: b.amount, currency: b.currency, from: b.from, external_reference: b.external_reference };
        campay.txs.push(tx);
        return send(200, { reference: tx.reference, ussd_code: "*126#", operator: b.from.startsWith("23769") ? "ORANGE" : "MTN" });
      }
      const tx = campay.txs.find((t) => req.url === `/api/transaction/${t.reference}/`);
      return tx ? send(200, tx) : send(404, { message: "Invalid transaction reference" });
    });
  });
  await new Promise<void>((r) => campay.server!.listen(Number(process.env.E2E_CAMPAY_PORT ?? 9911), "127.0.0.1", r));
});
test.afterAll(() => new Promise<void>((r) => (campay.server ? campay.server.close(() => r()) : r())));

const money = (n: number) => formatXaf(n);
const API = process.env.E2E_API_URL ?? "http://localhost:8080/api";

/** Campay's callback for a transaction: GET /webhooks/campay with an HS256 JWT signed with the webhook key. */
async function campayWebhook(tx: { reference: string; external_reference: string; status: string }) {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ exp: Math.floor(Date.now() / 1000) + 300 })}`;
  const sig = createHmac("sha256", process.env.E2E_CAMPAY_WEBHOOK_KEY ?? "e2e").update(unsigned).digest("base64url");
  const qs = new URLSearchParams({ reference: tx.reference, external_reference: tx.external_reference, status: tx.status, signature: `${unsigned}.${sig}` });
  const res = await fetch(`${API}/webhooks/campay?${qs}`);
  expect(res.status).toBe(200);
}

/** The seeded admin, signed in on /admin in its own browser context; null without credentials (the Phase 7 part is skipped). */
async function adminTab(browser: Browser) {
  try {
    process.loadEnvFile(`${__dirname}/../../../.env`); // Playwright loads specs as CommonJS
  } catch {
    // env injected
  }
  const phone = process.env.SEED_ADMIN_PHONE?.replace(/\D/g, "").slice(-9);
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!phone || !password) return null;
  const ctx = await browser.newContext();
  const admin = await ctx.newPage();
  await admin.goto("/sign-in?next=%2Fadmin");
  await admin.getByRole("textbox", { name: "Numéro de téléphone" }).fill(phone);
  await admin.getByRole("textbox", { name: "Mot de passe" }).fill(password);
  await admin.getByRole("button", { name: "Se connecter" }).click();
  await expect(admin).toHaveURL(/\/admin$/);
  const bell = admin.getByRole("button", { name: /^Notifications/ });
  await expect(bell).toBeVisible();
  return { ctx, admin, bell };
}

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

test("browse -> cart with a delivery estimate before sign-in -> checkout -> pay by Mobile Money (declined, then approved) -> PAID; the admin gets toasts", async ({ page, browser }) => {
  test.setTimeout(300_000);
  const stamp = String(Date.now());
  const phone = `69${stamp.slice(-7)}`; // unique 9-digit Cameroon number
  const staff = await adminTab(browser);
  if (!staff) console.log("no SEED_ADMIN_PHONE / SEED_ADMIN_PASSWORD: admin notifications not checked");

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
  // W2: the cart drawer shows the same place, fee and estimated total as the cart page
  await page.getByRole("link", { name: "Panier, 1 article" }).first().click();
  const drawer2 = page.getByRole("dialog", { name: "Panier (1)" });
  await expect(drawer2.getByText(`Livraison à Bonamoussadi : ${money(1000)}`)).toBeVisible();
  await expect(drawer2.getByText(money(price + 1000))).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(drawer2).toBeHidden();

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

  // 5. Address step: new customer, the chosen place is prefilled (Douala / Bonamoussadi); add the landmark. W5: the
  // new-address card has its own label, not the step's question.
  await expect(page.getByRole("radio", { name: "Livrer à une nouvelle adresse" })).toBeChecked();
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
  // Phase 7: the admin tab's live region, watched from now on (a toast stays 4 s): the new-order toast's text
  const orderToast = staff?.admin.waitForFunction(
    () => /(Nouvelle commande|New order) CMD-\d+/.exec(document.querySelector('[role="status"][aria-live="polite"]')?.textContent ?? "")?.[0],
    undefined,
    { timeout: 30_000 },
  );
  const payClicked = Date.now();
  await page.getByRole("button", { name: `Payer ${money(price + 1000)}` }).click();

  // 7. The order page: number, PENDING_PAYMENT, books reserved until the end of the payment window
  await expect(page).toHaveURL(/\/account\/orders\/[\w-]+\?placed=1$/);
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText(/^Commande CMD-\d{5,}$/);
  console.log(`order page shown ${Date.now() - payClicked} ms after Pay`); // W6: mostly POST /checkout (Neon), see T8b-report
  await expect(page.getByText("Paiement en attente", { exact: true })).toBeVisible();
  await expect(page.getByText(/vos livres sont réservés jusqu'à \d{2}:\d{2}/)).toBeVisible();
  await expect(page.getByText(money(price + 1000)).first()).toBeVisible();
  const number = await heading.textContent();
  const orderNumber = number!.replace("Commande ", "");

  // 7b. The admin tab got the new-order toast (in the admin's own language)
  if (orderToast) expect(await (await orderToast).jsonValue()).toMatch(new RegExp(` ${orderNumber}$`));

  // 8. Payment step (F05, R5): TEST MODE banner; the account number is prefilled and picks its operator (69x: Orange)
  const step = page.getByRole("region", { name: "Payer par Mobile Money" });
  await expect(step.getByText(`MODE TEST : ${money(25)} seront débités au lieu de ${money(price + 1000)}.`)).toBeVisible();
  const payer = step.getByLabel("Numéro Mobile Money qui paie");
  await expect(payer).toHaveValue(`${phone[0]} ${phone.slice(1, 3)} ${phone.slice(3, 5)} ${phone.slice(5, 7)} ${phone.slice(7)}`);
  await expect(step.getByRole("radio", { name: "Orange Money" })).toBeChecked();
  // another payer number: its MTN prefix switches the operator
  const mtn = `67${stamp.slice(-7)}`;
  await payer.fill(mtn);
  await expect(step.getByRole("radio", { name: "MTN Mobile Money" })).toBeChecked();
  await step.getByRole("button", { name: `Payer ${money(25)}` }).click();

  // 9. Waiting screen (F06): approve on the phone, USSD code, countdown; the phone declines -> failed screen (U5)
  await expect(page.getByRole("heading", { name: "Validez le paiement sur votre téléphone" })).toBeVisible();
  await expect(page.getByText("*126#")).toBeVisible();
  await expect(page.getByRole("timer")).toHaveText(/^Temps restant : (4:\d{2}|5:00)$/);
  expect(campay.txs.at(-1)).toMatchObject({ amount: "25", currency: "XAF", from: `237${mtn}` });
  // with /me connected the screen asks for the status every 15 s, not 3 s: count the status requests while it waits
  let polls = 0;
  const countPolls = (r: { url: () => string }) => void (/\/api\/me\/payments\/[\w-]+$/.test(r.url()) && polls++);
  page.on("request", countPolls);
  const waitStart = Date.now();
  campay.answer("FAILED");
  await expect(page.getByRole("heading", { name: "Le paiement n'a pas abouti" })).toBeVisible({ timeout: 45_000 });
  page.off("request", countPolls);
  console.log(`declined: failed screen after ${Date.now() - waitStart} ms, ${polls} status request(s) meanwhile (pushed)`);

  // 10. Switch operator: the Orange number again, a new attempt (its own key: Campay gets a second, distinct prompt)
  await payer.fill(phone);
  await expect(step.getByRole("radio", { name: "Orange Money" })).toBeChecked();
  await step.getByRole("button", { name: `Payer ${money(25)}` }).click();
  await expect(page.getByRole("heading", { name: "Validez le paiement sur votre téléphone" })).toBeVisible();
  expect(campay.txs).toHaveLength(2);
  expect(campay.txs[1]).toMatchObject({ from: `237${phone}` });
  expect(campay.txs[1].external_reference).not.toBe(campay.txs[0].external_reference);

  // 11. A reload resumes the waiting screen; the phone approves and Campay calls the webhook -> the order is PAID
  // (success screen, next steps), pushed on /me; the admin tab shows the payment toast within 2 s of the commit.
  await page.reload();
  await expect(page.getByRole("heading", { name: "Validez le paiement sur votre téléphone" })).toBeVisible();
  const paidToast = staff?.admin.getByRole("status").filter({ hasText: new RegExp(`(Paiement reçu|Payment received) · ${orderNumber}`) });
  await campayWebhook(campay.answer("SUCCESSFUL")); // 200 = the payment is committed SUCCESSFUL
  const committed = Date.now();
  if (paidToast) {
    await expect(paidToast).toBeVisible({ timeout: 2000 });
    console.log(`admin payment toast ${Date.now() - committed} ms after the webhook's 200`);
  }
  await expect(page.getByRole("heading", { name: "Paiement reçu : commande confirmée" })).toBeVisible({ timeout: 60_000 });
  console.log(`customer page PAID ${Date.now() - committed} ms after the webhook's 200`);
  await expect(page.getByText(`Merci ! Votre commande ${number?.replace("Commande ", "")} est payée.`, { exact: false })).toBeVisible();
  await expect(page.getByText("Payée", { exact: true })).toBeVisible();
  await expect(page.getByText("Paiement reçu", { exact: true })).toBeVisible(); // timeline entry
  await expect(page.getByRole("region", { name: "Payer par Mobile Money" })).toHaveCount(0);
  expect(campay.txs).toHaveLength(2); // nothing asked twice
  console.log(`order ${number} for +237${phone}: paid (fake Campay, 25 XAF)`);

  // 12. The admin's bell lists the payment; opening it marks it read and goes to the order. The centre's Payments tab has it.
  if (!staff) return;
  const { admin, bell, ctx } = staff;
  const before = Number((await bell.getAttribute("aria-label"))!.match(/\d+/)?.[0] ?? 0);
  expect(before).toBeGreaterThan(0);
  await bell.click();
  const menu = admin.getByRole("menu");
  const item = menu.getByRole("menuitem", { name: new RegExp(`(Paiement reçu|Payment received) · ${orderNumber}`) });
  await expect(item).toBeVisible();
  await item.press("Enter"); // keyboard-usable dropdown
  await expect(admin).toHaveURL(/\/admin\/orders\/[\w-]+$/);
  expect(await bell.evaluate((el) => el === document.activeElement)).toBe(false); // W10: focus does not go back to the bell
  await expect(bell).toHaveAttribute("aria-label", before - 1 ? new RegExp(`\\b${before - 1}\\b`) : /^Notifications$/);
  await admin.goto("/admin/notifications");
  await admin.getByRole("button", { name: /^(Paiements|Payments)( \d+)?$/ }).click(); // the tab name ends with its count once loaded
  await expect(admin.getByRole("link", { name: new RegExp(`(Paiement reçu|Payment received) · ${orderNumber}`) })).toBeVisible();
  await expect(admin.getByRole("link", { name: new RegExp(`(Nouvelle commande|New order) ${orderNumber}`) })).toHaveCount(0); // other tab
  // W8: "Mark all as read" turns the rows read at once (no unread dot left while the list is read again)
  const markAll = admin.getByRole("button", { name: /^(Tout marquer comme lu|Mark all as read)$/ });
  if (await markAll.isEnabled()) {
    await markAll.click();
    await expect(admin.locator("tbody").getByText(/^(non lue|unread)$/)).toHaveCount(0, { timeout: 1500 });
  }
  await admin.request.post(`${API}/auth/logout`, { headers: { "x-csrf": "1" } }); // revokes the test's session
  await ctx.close();
});

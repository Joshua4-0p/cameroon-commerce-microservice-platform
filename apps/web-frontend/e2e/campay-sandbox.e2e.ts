// OPT-IN, never run by default (CI included): one real payment round trip against the CAMPAY SANDBOX (demo.campay.net,
// test money, no real debit). Skipped unless E2E_CAMPAY_SANDBOX=1. Run it ALONE (checkout.e2e.ts binds a fake Campay):
//   payment-service started with the sandbox app's credentials (CAMPAY_BASE_URL=https://demo.campay.net/api plus its
//   CAMPAY_APP_USERNAME / CAMPAY_APP_PASSWORD or CAMPAY_PERMANENT_TOKEN, CAMPAY_WEBHOOK_KEY) and
//   CAMPAY_TEST_AMOUNT_XAF at most 100 (the sandbox refuses more);
//   E2E_CAMPAY_SANDBOX=1 pnpm --filter web-frontend e2e campay-sandbox
//   pnpm --filter web-frontend e2e:cleanup    afterwards
// The sandbox's test numbers answer on their own: 237677777777 (MTN) and 237699999999 (Orange) succeed,
// 237677777770 (MTN) and 237699999990 (Orange) fail. The webhook cannot reach a local stack: payment-service's poller
// brings each answer (allow a few minutes).
import { expect, test } from "@playwright/test";

test.skip(process.env.E2E_CAMPAY_SANDBOX !== "1", "opt-in: E2E_CAMPAY_SANDBOX=1 (Campay sandbox, see the header)");

test("Campay sandbox: a failing number, then a succeeding one -> PAID", async ({ page }) => {
  test.setTimeout(900_000);
  const stamp = String(Date.now());

  // A book in stock, in the cart, delivered to Douala.
  await page.goto("/");
  await page.goto((await page.locator('main a[href^="/p/"]').first().getAttribute("href"))!);
  await page.getByRole("button", { name: "Ajouter au panier" }).click();
  await page.getByRole("dialog", { name: /^Panier/ }).getByRole("link", { name: "Voir le panier" }).click();
  await page.getByRole("button", { name: "Choisir ma ville" }).click();
  const picker = page.getByRole("dialog", { name: "Où livrer ?" });
  await picker.getByLabel("Région").selectOption({ label: "Littoral" });
  await picker.getByLabel("Département").selectOption({ label: "Wouri" });
  await picker.getByLabel("Ville").selectOption({ label: "Douala" });
  await picker.getByLabel("Quartier (facultatif)").fill("Akwa");
  await picker.getByRole("button", { name: "Utiliser ce lieu" }).click();
  await page.getByRole("region", { name: "Récapitulatif" }).getByRole("link", { name: "Commander" }).click();
  await page.getByRole("link", { name: "Créer un compte" }).click();
  await page.getByRole("textbox", { name: "Nom complet" }).fill(`E2E Playwright sandbox ${stamp}`);
  await page.getByRole("textbox", { name: "Numéro de téléphone" }).fill(`69${stamp.slice(-7)}`);
  await page.getByRole("textbox", { name: "Mot de passe" }).fill(`e2e-${stamp}`);
  await page.getByRole("button", { name: "Créer mon compte" }).click();
  await expect(page).toHaveURL(/\/checkout$/, { timeout: 60_000 });
  await page.getByLabel("Repère").fill("Test sandbox");
  await page.getByRole("button", { name: "Continuer" }).click();
  await page.getByRole("button", { name: /^Payer / }).click();
  await expect(page).toHaveURL(/\/account\/orders\/[\w-]+/, { timeout: 60_000 });

  // Safety: the test-mode banner must be there and ask at most 100 FCFA, or nothing is sent.
  const step = page.getByRole("region", { name: "Payer par Mobile Money" });
  const banner = (await step.getByText(/^MODE TEST/).textContent()) ?? "";
  const amount = Number(banner.match(/MODE TEST : ([\d\s\u202f\u00a0]+)/)?.[1].replace(/\D/g, ""));
  expect(amount, "CAMPAY_TEST_AMOUNT_XAF must be set and at most 100").toBeGreaterThan(0);
  expect(amount).toBeLessThanOrEqual(100);
  const payer = step.getByLabel("Numéro Mobile Money qui paie");
  const pay = step.getByRole("button", { name: /^Payer / });

  // The failing MTN number -> failed screen.
  await payer.fill("677777770");
  await pay.click();
  await expect(page.getByRole("heading", { name: "Validez le paiement sur votre téléphone" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Le paiement n'a pas abouti" })).toBeVisible({ timeout: 300_000 });

  // The succeeding MTN number -> PAID.
  await payer.fill("677777777");
  await pay.click();
  await expect(page.getByRole("heading", { name: "Paiement reçu : commande confirmée" })).toBeVisible({ timeout: 300_000 });
  await expect(page.getByText("Payée", { exact: true })).toBeVisible();
});

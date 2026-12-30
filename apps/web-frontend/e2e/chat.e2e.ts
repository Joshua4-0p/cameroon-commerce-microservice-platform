// Phase 8 E2E (live chat): a customer (fresh "E2E Playwright …" account) and the seeded admin chat in real time from two
// browser contexts: "Chat with us" on a book -> the agent's inbox (unassigned, unread badge, book in the context
// sidebar) -> typing indicator -> reply (first reply assigns it) -> sent / read states -> the widget stays open across
// pages. Optional Exit check: with E2E_GATEWAY_RESTART_CMD (a command that restarts the gateway and returns), both
// sides write while the gateway is down; after it is back, each side shows every message exactly once and the stored
// conversation is gap-free.
//   pnpm --filter web-frontend e2e e2e/chat.e2e.ts     (needs SEED_ADMIN_PHONE / SEED_ADMIN_PASSWORD in the root .env)
//   pnpm --filter web-frontend e2e:cleanup             (removes the customer and their conversations)
import { execSync } from "node:child_process";
import { type BrowserContext, expect, type Page, test } from "@playwright/test";

const API = process.env.E2E_API_URL ?? "http://localhost:8080/api";
const CSRF = { "x-csrf": "1" };

function adminCredentials() {
  try {
    process.loadEnvFile(`${__dirname}/../../../.env`);
  } catch {
    // env injected
  }
  const phone = process.env.SEED_ADMIN_PHONE?.replace(/\D/g, "").slice(-9);
  const password = process.env.SEED_ADMIN_PASSWORD;
  return phone && password ? { phone, password } : null;
}

/** The widget's or the inbox's log: the bubbles with exactly this text. */
const bubbles = (scope: Page | ReturnType<Page["getByRole"]>, text: string) => scope.getByRole("log").getByText(text, { exact: true });

test("customer and agent chat in real time; the widget survives navigation; a gateway restart loses and doubles nothing", async ({ browser }) => {
  test.setTimeout(300_000);
  const creds = adminCredentials();
  test.skip(!creds, "no SEED_ADMIN_PHONE / SEED_ADMIN_PASSWORD");
  const stamp = String(Date.now());
  const name = `E2E Playwright chat ${stamp}`;

  // Customer: a fresh account (API, cookies land in this context), then a book page.
  const cctx: BrowserContext = await browser.newContext();
  const reg = await cctx.request.post(`${API}/auth/register`, {
    headers: CSRF,
    data: { fullName: name, phone: `65${stamp.slice(-7)}`, password: `e2e-${stamp}`, locale: "fr" },
  });
  expect(reg.status()).toBe(201);
  const customer = await cctx.newPage();
  await customer.goto("/");
  await customer.locator('main a[href^="/p/"]').first().click();
  await expect(customer).toHaveURL(/\/p\//);
  const title = (await customer.getByRole("heading", { level: 1 }).textContent())!.trim();

  // Agent: the seeded admin on the inbox.
  const actx = await browser.newContext();
  const agent = await actx.newPage();
  await agent.goto("/sign-in?next=%2Fadmin%2Fsupport");
  await agent.getByRole("textbox", { name: "Numéro de téléphone" }).fill(creds!.phone);
  await agent.getByRole("textbox", { name: "Mot de passe" }).fill(creds!.password);
  await agent.getByRole("button", { name: "Se connecter" }).click();
  await expect(agent).toHaveURL(/\/admin\/support/);
  // the admin's pages are in the admin's own language (FR or EN)
  await expect(agent.getByRole("button", { name: /^(Non attribuées|Unassigned)$/ })).toHaveAttribute("aria-pressed", "true");

  // 1. "Chat with us" opens the widget about this book; the composer has focus; Enter sends.
  await customer.locator("#content").getByRole("button", { name: "Discuter avec nous" }).click();
  const widget = customer.getByRole("dialog", { name: "Discussion avec la librairie" });
  await expect(widget.getByText(title)).toBeVisible();
  const box = widget.getByRole("textbox", { name: "Votre message" });
  await expect(box).toBeFocused();
  const q1 = `Bonjour, ce livre est-il disponible en poche ? <b>${stamp}</b>`; // markup must stay text
  await box.fill(q1);
  await box.press("Enter");
  await expect(bubbles(widget, q1)).toBeVisible();
  await expect(widget.getByRole("log").getByText("Envoyé")).toBeVisible();
  const sent = Date.now();

  // 2. The agent's inbox gets it live: unassigned row with an unread badge; the conversation shows the book.
  const row = agent.getByRole("button", { name: new RegExp(name) });
  await expect(row).toBeVisible({ timeout: 10_000 });
  console.log(`inbox row ${Date.now() - sent} ms after the customer's ok ack`);
  await expect(row.getByText(/^(1 message non lu|1 unread message)$/)).toBeAttached();
  await row.click();
  const pane = agent.getByRole("region", { name: new RegExp(`^(Conversation avec|Conversation with) ${name}$`) });
  await expect(bubbles(pane, q1)).toBeVisible();
  await expect(agent.locator("b")).toHaveCount(0); // rendered as text, never HTML
  await expect(agent.getByRole("complementary", { name: /^(Contexte|Context)$/ }).getByText(title)).toBeVisible();

  // 3. Read receipt (the agent opened it) and typing indicator, then the reply (it assigns the conversation).
  await expect(widget.getByRole("log").getByText("Lu", { exact: true })).toBeVisible();
  const reply = pane.getByRole("textbox", { name: /^(Votre message|Your message)$/ });
  await reply.pressSequentially("Bonjour ! Oui", { delay: 30 });
  await expect(widget.getByText("Le service client écrit…")).toBeVisible();
  await reply.fill(`Bonjour ! Oui, en poche à 3 500 FCFA. ${stamp}`);
  const replied = Date.now();
  await reply.press("Enter");
  await expect(bubbles(widget, `Bonjour ! Oui, en poche à 3 500 FCFA. ${stamp}`)).toBeVisible();
  console.log(`agent -> customer ${Date.now() - replied} ms`);
  await expect(pane.getByText(/(Suivie par Vous|Handled by You)/)).toBeVisible(); // first staff reply assigned it

  // 4. The widget stays open across pages (another route group), with the conversation.
  await customer.getByRole("link", { name: "Mon compte" }).first().click();
  await expect(customer).toHaveURL(/\/account$/);
  await expect(bubbles(widget, q1)).toBeVisible();
  await customer.getByRole("link", { name: /Mes messages/ }).click();
  await expect(customer.getByRole("heading", { name: "Mes messages", level: 1 })).toBeVisible();
  await expect(customer.getByRole("main").getByText(title)).toBeVisible();

  // 5. Exit: the gateway restarts while both sides write; after the reconnect nothing is lost or doubled.
  const restart = process.env.E2E_GATEWAY_RESTART_CMD;
  const texts = [q1, `Bonjour ! Oui, en poche à 3 500 FCFA. ${stamp}`];
  if (restart) {
    execSync(restart, { stdio: "inherit" }); // returns once the old process is gone and a new one is starting
    await expect(widget.getByText(/reconnexion/)).toBeVisible({ timeout: 15_000 });
    const c2 = `Je la commande alors. ${stamp}`;
    const a2 = `Parfait, elle vous attend. ${stamp}`;
    await box.fill(c2);
    await box.press("Enter");
    await reply.fill(a2);
    await reply.press("Enter");
    await expect(widget.getByRole("log").getByText("Envoi…")).toBeVisible(); // in the outbox while the gateway is down
    const down = Date.now();
    for (const [where, text] of [
      [widget, c2],
      [widget, a2],
      [pane, c2],
      [pane, a2],
    ] as const)
      await expect(bubbles(where, text)).toHaveCount(1, { timeout: 60_000 });
    console.log(`after the restart both sides show both messages ${Date.now() - down} ms after sending`);
    await expect(widget.getByText(/reconnexion/)).toHaveCount(0);
    texts.push(c2, a2);
  } else console.log("no E2E_GATEWAY_RESTART_CMD: restart check skipped");

  // Stored once each, gap-free, and each side shows each message once.
  const list = await (await cctx.request.get(`${API}/me/conversations?pageSize=5`)).json();
  const conv = list.items[0];
  const page = await (await cctx.request.get(`${API}/me/conversations/${conv.id}/messages?limit=100`)).json();
  expect(page.items.map((m: { seq: number }) => m.seq)).toEqual(texts.map((_, i) => i + 1));
  // each once (the two written during the restart are flushed by two clients: either order)
  expect(page.items.map((m: { body: string }) => m.body).sort()).toEqual([...texts].sort());
  for (const text of texts) {
    await expect(bubbles(widget, text)).toHaveCount(1);
    await expect(bubbles(pane, text)).toHaveCount(1);
  }

  // Close (confirmation states the consequence); the customer sees it closed live.
  await pane.getByRole("button", { name: /^(Clôturer|Close)$/ }).click();
  await agent.getByRole("alertdialog").getByRole("button", { name: /^(Clôturer|Close)$/ }).click();
  await expect(widget.getByText("Cette conversation a été clôturée. Écrivez un message pour la rouvrir.")).toBeVisible();
  await expect(pane.getByText(/^(Conversation clôturée|Conversation closed)/)).toBeVisible();

  // The widget folds into the launcher with Esc; focus goes back.
  await box.press("Escape");
  await expect(widget).toBeHidden();
  await expect(customer.getByRole("button", { name: /Ouvrir la discussion/ })).toBeFocused();

  await agent.request.post(`${API}/auth/logout`, { headers: CSRF });
  await cctx.request.post(`${API}/auth/logout`, { headers: CSRF });
  await actx.close();
  await cctx.close();
});

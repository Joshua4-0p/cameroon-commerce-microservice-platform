// Phase 9 Exit E2E: an order goes from placement to DELIVERED entirely from the admin; every step appears in its
// timeline and in the audit log; the customer's details page shows the same order count and total as their order
// history; a staff cancel (with a reason) reaches the customer's order timeline. Against a running stack (all services,
// gateway, `next start`, RabbitMQ) with the seeded admin's credentials (SEED_ADMIN_PHONE / SEED_ADMIN_PASSWORD in the
// repo-root .env). The customer side goes through the REST API (checkout and payment are covered by checkout.e2e.ts);
// the admin side only through the browser.
//   pnpm --filter web-frontend e2e admin       then   pnpm --filter web-frontend e2e:cleanup
// Payments go to a FAKE Campay served by this spec on 127.0.0.1:${E2E_CAMPAY_PORT:-9911}: start payment-service with
//   CAMPAY_BASE_URL=http://127.0.0.1:9911/api CAMPAY_PERMANENT_TOKEN=e2e CAMPAY_WEBHOOK_KEY=e2e CAMPAY_TEST_AMOUNT_XAF=25
// Never point it at the real Campay.
import { createHmac, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import { expect, request, test } from "@playwright/test";
import type { AdminOrderView, AuthUserResponse, InventoryPageResponse, LocationListResponse, OrderView, PaymentView } from "@repo/contracts";
import { formatXaf } from "../src/lib/format";

const API = process.env.E2E_API_URL ?? "http://localhost:8080/api";
const txs: { reference: string; status: string; amount: string; currency: string; from: string; external_reference: string }[] = [];
let fake: Server | undefined;

test.beforeAll(async () => {
  fake = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const send = (code: number, o: unknown) => res.writeHead(code, { "content-type": "application/json" }).end(JSON.stringify(o));
      if (req.method === "POST" && req.url === "/api/collect/") {
        const b = JSON.parse(raw);
        const tx = { reference: randomUUID(), status: "PENDING", amount: b.amount, currency: b.currency, from: b.from, external_reference: b.external_reference };
        txs.push(tx);
        return send(200, { reference: tx.reference, ussd_code: "*126#", operator: "ORANGE" });
      }
      const tx = txs.find((t) => req.url === `/api/transaction/${t.reference}/`);
      return tx ? send(200, tx) : send(404, { message: "Invalid transaction reference" });
    });
  });
  await new Promise<void>((r) => fake!.listen(Number(process.env.E2E_CAMPAY_PORT ?? 9911), "127.0.0.1", r));
});
test.afterAll(() => new Promise<void>((r) => (fake ? fake.close(() => r()) : r())));

/** A REST client with its own cookie jar; mutations carry the CSRF header. */
async function client() {
  const ctx = await request.newContext({ extraHTTPHeaders: { "x-csrf": "1" } });
  const call = async <T,>(method: string, path: string, data?: unknown, headers?: Record<string, string>) => {
    const res = await ctx.fetch(`${API}${path}`, { method, data, headers });
    expect(res.ok(), `${method} ${path} -> ${res.status()} ${await res.text()}`).toBe(true);
    return (await res.json().catch(() => undefined)) as T;
  };
  return { ctx, call };
}

/** Campay's callback: GET /webhooks/campay with an HS256 JWT signed with the webhook key. */
async function webhook(tx: (typeof txs)[number]) {
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${b64({ alg: "HS256", typ: "JWT" })}.${b64({ exp: Math.floor(Date.now() / 1000) + 300 })}`;
  const sig = createHmac("sha256", process.env.E2E_CAMPAY_WEBHOOK_KEY ?? "e2e").update(unsigned).digest("base64url");
  const qs = new URLSearchParams({ reference: tx.reference, external_reference: tx.external_reference, status: tx.status, signature: `${unsigned}.${sig}` });
  expect((await fetch(`${API}/webhooks/campay?${qs}`)).status).toBe(200);
}

/** Douala (Littoral > Wouri), the address of every test order. */
async function doualaAddress(call: Awaited<ReturnType<typeof client>>["call"], name: string, phone: string) {
  const kids = async (parentId?: string) => (await call<LocationListResponse>("GET", `/locations${parentId ? `?parentId=${parentId}` : ""}`)).items;
  const [root] = await kids();
  const region = (await kids(root.id)).find((n) => n.name === "Littoral")!;
  const division = (await kids(region.id)).find((n) => n.name === "Wouri")!;
  const city = (await call<LocationListResponse>("GET", `/locations?parentId=${division.id}&level=CITY`)).items.find((n) => n.name === "Douala")!;
  return { recipientName: name, recipientPhone: phone, regionId: region.id, divisionId: division.id, cityId: city.id, quarterText: "Bonamoussadi", landmark: "Face à la pharmacie, portail bleu" };
}

test("an order from placement to DELIVERED entirely from the admin; history, audit and customer stats agree", async ({ browser }) => {
  test.setTimeout(300_000);
  try {
    process.loadEnvFile(`${__dirname}/../../../.env`);
  } catch {
    // env injected
  }
  const adminPhone = process.env.SEED_ADMIN_PHONE?.replace(/\D/g, "").slice(-9);
  const adminPassword = process.env.SEED_ADMIN_PASSWORD;
  test.skip(!adminPhone || !adminPassword, "needs SEED_ADMIN_PHONE / SEED_ADMIN_PASSWORD");

  // ---- Customer (REST): sign up, 1 copy of an edition with plenty of stock, checkout to Douala, pay (fake Campay)
  const stamp = String(Date.now());
  const phone = `69${stamp.slice(-7)}`;
  const name = `E2E Playwright ${stamp}`;
  const staffApi = await client();
  await staffApi.call("POST", "/auth/login", { identifier: adminPhone, password: adminPassword });
  const stock = await staffApi.call<InventoryPageResponse>("GET", "/admin/inventory?status=in&pageSize=50");
  const edition = stock.items.find((r) => r.isActive && r.productActive && r.stockAvailable > r.lowStockThreshold + 4);
  expect(edition, "an edition with stock to spare").toBeTruthy();
  const me = await client();
  await me.call<AuthUserResponse>("POST", "/auth/register", { fullName: name, phone, password: `e2e-${stamp}` });
  const address = await doualaAddress(me.call, name, phone);
  const place = async () => {
    await me.call("POST", "/cart/items", { variantId: edition!.variantId, quantity: 1 });
    return me.call<OrderView>("POST", "/checkout", { address }, { "idempotency-key": randomUUID() });
  };
  const order = await place();
  await me.call<PaymentView>("POST", `/me/orders/${order.id}/payments`, { channel: "ORANGE_MONEY", phone }, { "idempotency-key": randomUUID() });
  await expect.poll(() => txs.length).toBe(1);
  txs[0].status = "SUCCESSFUL";
  await webhook(txs[0]);
  await expect.poll(async () => (await me.call<OrderView>("GET", `/me/orders/${order.id}`)).status, { timeout: 30_000 }).toBe("PAID");
  console.log(`order ${order.number} placed and paid (${formatXaf(order.totalXaf)})`);

  // ---- Admin (browser only)
  const ctx = await browser.newContext();
  const admin = await ctx.newPage();
  await admin.goto("/sign-in?next=%2Fadmin");
  await admin.getByRole("textbox", { name: "Numéro de téléphone" }).fill(adminPhone!);
  await admin.getByRole("textbox", { name: "Mot de passe" }).fill(adminPassword!);
  await admin.getByRole("button", { name: "Se connecter" }).click();
  await expect(admin).toHaveURL(/\/admin$/);
  // the admin works in their account's language: FR or EN
  const en = (await admin.locator("html").getAttribute("lang")) === "en";
  const L = (fr: string, english: string) => (en ? english : fr);

  // Home: "To do" first (orders to ship), then the KPI tiles and the revenue chart (ADMIN)
  await expect(admin.getByRole("heading", { name: L("À faire", "To do") })).toBeVisible();
  // in <main>: the sidebar's Orders link is also named "… 1 order to ship" once its badge has loaded
  await expect(admin.getByRole("main").getByRole("link", { name: en ? /orders? to ship/ : /commandes? à expédier/ })).toBeVisible();
  await expect(admin.getByRole("heading", { name: L("Chiffre d'affaires par jour", "Revenue per day") })).toBeVisible();
  // the sidebar's Orders badge
  await expect(admin.getByRole("navigation", { name: L("Navigation de l'admin", "Admin navigation") }).getByText(en ? /orders? to ship/ : /commandes? à expédier/)).toBeAttached();

  // 1. Find the order by the customer's phone (global search, typed the Cameroonian way) and open it
  const search = admin.getByRole("searchbox", { name: L("Recherche globale", "Global search") });
  await search.fill(`${phone[0]} ${phone.slice(1, 3)} ${phone.slice(3, 5)} ${phone.slice(5, 7)} ${phone.slice(7)}`);
  await search.press("Enter");
  await expect(admin).toHaveURL(/\/admin\/orders\?q=/);
  const row = admin.getByRole("link", { name: order.number, exact: true });
  await expect(row).toBeVisible();
  await expect(admin.getByRole("link", { name: order.number })).toHaveCount(1); // exactly that order

  // 2a. The first step from the list (R3): check the row, bulk "Start preparing", confirm
  await admin.getByRole("checkbox", { name: L(`Sélectionner la commande ${order.number}`, `Select order ${order.number}`) }).check();
  await admin.getByRole("button", { name: L("Commencer la préparation", "Start preparing") }).click();
  const bulkDialog = admin.getByRole("alertdialog", { name: L("Commencer la préparation de 1 commande ?", "Start preparing 1 order?") });
  await bulkDialog.getByRole("button", { name: L("Commencer la préparation", "Start preparing") }).click();
  await expect(bulkDialog).toBeHidden({ timeout: 20_000 });
  await expect(admin.getByRole("row").filter({ hasText: order.number }).getByText(L("En préparation", "Being prepared")).filter({ visible: true })).toBeVisible({ timeout: 20_000 });
  await row.click();
  await expect(admin.getByRole("heading", { level: 1, name: order.number })).toBeVisible();
  await expect(admin.getByText(`${L("Repère : ", "Landmark: ")}Face à la pharmacie, portail bleu`).first()).toBeVisible();
  await expect(admin.getByText(L("A payé cette commande", "Paid this order"))).toBeVisible();

  // 2b. Then the primary button: PROCESSING -> SHIPPED -> DELIVERED, each in the timeline with who
  const timeline = admin.locator("ol").filter({ hasText: L("Commande passée", "Order placed") });
  await expect(timeline.getByText(L("Mise en préparation", "Marked as being prepared"))).toBeVisible();
  for (const [button, entry] of [
    [L("Marquer comme expédiée", "Mark as shipped"), L("Marquée comme expédiée", "Marked as shipped")],
    [L("Marquer comme livrée", "Mark as delivered"), L("Marquée comme livrée", "Marked as delivered")],
  ]) {
    await admin.getByRole("button", { name: button }).click();
    await expect(timeline.getByText(entry)).toBeVisible({ timeout: 20_000 });
  }
  await expect(admin.getByRole("button", { name: /^(Commencer|Marquer|Start|Mark as)/ })).toHaveCount(0); // nothing after DELIVERED
  await expect(admin.getByRole("button", { name: L("Autres actions", "More actions") })).toHaveCount(0); // no cancel after shipping
  const steps = await timeline.locator("li").allTextContents();
  console.log(steps.join("\n"));
  expect(steps.filter((s) => /Mise en préparation|expédiée|livrée|being prepared|shipped|delivered/.test(s)).every((s) => !/Automatique|Automatic/.test(s))).toBe(true);

  // Packing slip: printing shows the slip and hides the admin chrome
  await admin.emulateMedia({ media: "print" });
  await expect(admin.getByRole("region", { name: L("Bon de préparation", "Packing slip") })).toBeVisible();
  await expect(search).toBeHidden();
  await admin.emulateMedia({ media: "screen" });

  // 3. The audit log has the three staff steps for this order
  await admin.getByRole("link", { name: L("Voir dans le journal d'audit", "See in the audit log") }).click();
  await expect(admin).toHaveURL(/\/admin\/audit\?entity=Order&entityId=/);
  await expect(admin.getByText(L("A changé le statut d'une commande", "Changed an order status"))).toHaveCount(3);

  // 4. The customer's details page: same count and total as their order history (paid orders)
  await admin.goBack();
  await admin.getByRole("link", { name, exact: true }).click();
  await expect(admin.getByRole("heading", { level: 1, name })).toBeVisible();
  const history = (await me.call<{ items: OrderView[] }>("GET", "/me/orders?pageSize=50")).items.filter((o) => !["PENDING_PAYMENT", "EXPIRED"].includes(o.status));
  const stats = admin.getByRole("region", { name: L("Chiffres", "Figures") });
  await expect(stats.getByText(String(history.length), { exact: true })).toBeVisible();
  await expect(stats.getByText(formatXaf(history.reduce((n, o) => n + o.totalXaf, 0))).first()).toBeVisible();
  await expect(admin.getByRole("link", { name: order.number })).toBeVisible();

  // 5. A second order, unpaid, cancelled from the admin with a reason the customer then sees
  const second = await place();
  await admin.goto(`/admin/orders/${second.id}`);
  await admin.getByRole("button", { name: L("Autres actions", "More actions") }).click();
  await admin.getByRole("menuitem", { name: L("Annuler la commande", "Cancel order") }).click();
  const dialog = admin.getByRole("alertdialog", { name: L(`Annuler la commande ${second.number} ?`, `Cancel order ${second.number}?`) });
  await expect(dialog.getByText(L("Votre motif est affiché au client", "Your reason is shown to the customer"))).toBeVisible();
  const confirm = dialog.getByRole("button", { name: L("Annuler la commande", "Cancel the order") });
  await confirm.click();
  await expect(dialog.getByText(L("Indiquez pourquoi la commande est annulée.", "Say why the order is cancelled."))).toBeVisible(); // reason required
  await dialog.getByLabel(L("Motif pour le client", "Reason for the customer")).fill("Livre épuisé chez l'éditeur");
  await confirm.click();
  await expect(admin.getByText(`${L("Motif : ", "Reason: ")}Livre épuisé chez l'éditeur`)).toBeVisible({ timeout: 20_000 });
  const mine = await me.call<OrderView>("GET", `/me/orders/${second.id}`);
  expect(mine.status).toBe("CANCELLED");
  expect(mine.history.at(-1)).toMatchObject({ toStatus: "CANCELLED", reason: "Livre épuisé chez l'éditeur" });
  // and the delivered order is unchanged for the customer
  expect((await me.call<AdminOrderView>("GET", `/me/orders/${order.id}`)).status).toBe("DELIVERED");

  await ctx.close();
  await me.ctx.dispose();
  await staffApi.ctx.dispose();
});

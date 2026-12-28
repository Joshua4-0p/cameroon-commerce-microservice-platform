import { createHash } from "node:crypto";
import { Controller, Inject, type OnModuleInit } from "@nestjs/common";
import { type ClientGrpc, GrpcMethod } from "@nestjs/microservices";
import { status } from "@grpc/grpc-js";
import { addCartItemSchema, CART_MAX_LINES, CART_MAX_QUANTITY, type CartIssue, setCartItemSchema } from "@repo/contracts";
import { order, product } from "@repo/proto";
import { PrismaService } from "@repo/service-kit";
import { parse, remote, requireField, rpcError, type Tx } from "./common";

// Cart (F03, G1). Lines hold an edition id and a quantity only: every read prices them with product-service's current
// data (GetVariantsByIds), so a price or stock the client sends never counts.

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

type CartKey = { userId: string } | { guestTokenHash: string };

/** The signed-in user's cart, else the guest's (the raw cookie value is hashed; only the hash is stored). */
function cartKey(ref?: order.CartRef): CartKey {
  if (ref?.userId) return { userId: ref.userId };
  if (ref?.guestToken) return { guestTokenHash: sha256(ref.guestToken) };
  throw rpcError(status.INVALID_ARGUMENT, "cart.userId or cart.guestToken is required");
}

export const itemsInOrder = { items: { orderBy: [{ createdAt: "asc" as const }, { id: "asc" as const }] } };

/** Creates the cart on first write; every write touches updatedAt (idle guest carts are deleted after GUEST_CART_DAYS). */
const touch = (tx: Tx, key: CartKey) => tx.cart.upsert({ where: key, create: key, update: { updatedAt: new Date() } });

/** One line priced by the catalogue now. An edition or book no longer sold is UNAVAILABLE (and has nothing available). */
export function cartLine(item: { variantId: string; quantity: number }, d: product.VariantDetail): order.CartLine {
  const v = d.variant!;
  const unavailable = !v.isActive || !d.productActive;
  const available = unavailable ? 0 : Math.max(0, v.stockAvailable);
  const issue: CartIssue | undefined = unavailable ? "UNAVAILABLE" : available === 0 ? "OUT_OF_STOCK" : available < item.quantity ? "INSUFFICIENT_STOCK" : undefined;
  return {
    variantId: v.id,
    productId: d.productId,
    slug: d.slug,
    title: d.title,
    authors: d.authors,
    imageUrl: d.imageUrl,
    format: v.format,
    language: v.language,
    isbn13: v.isbn13,
    unitPriceXaf: v.priceXaf,
    quantity: item.quantity,
    lineTotalXaf: v.priceXaf * item.quantity,
    available,
    issue,
  };
}

/** Subtotal and count over the lines still on sale. */
export function cartOf(items: order.CartLine[]): order.Cart {
  const onSale = items.filter((l) => l.issue !== "UNAVAILABLE");
  return { items, subtotalXaf: onSale.reduce((s, l) => s + l.lineTotalXaf, 0), itemCount: onSale.reduce((s, l) => s + l.quantity, 0) };
}

/** Prices cart items with one GetVariantsByIds call. `gone`: editions that no longer exist at all. */
export async function priceLines(products: product.ProductServiceClient, items: { variantId: string; quantity: number }[]) {
  if (!items.length) return { lines: [] as order.CartLine[], gone: [] as string[] };
  const { items: details } = await remote(products.getVariantsByIds({ ids: items.map((i) => i.variantId) }));
  const byId = new Map(details.map((d) => [d.variant!.id, d]));
  return {
    lines: items.filter((i) => byId.has(i.variantId)).map((i) => cartLine(i, byId.get(i.variantId)!)),
    gone: items.filter((i) => !byId.has(i.variantId)).map((i) => i.variantId),
  };
}

@Controller()
export class CartController implements Pick<order.OrderServiceController, "getCart" | "addCartItem" | "setCartItem" | "mergeGuestCart">, OnModuleInit {
  private products!: product.ProductServiceClient;

  constructor(
    private readonly prisma: PrismaService,
    @Inject("product") private readonly client: ClientGrpc,
  ) {}

  onModuleInit() {
    this.products = this.client.getService<product.ProductServiceClient>(product.PRODUCT_SERVICE_NAME);
  }

  /** No cart yet = an empty one (nothing is created by a read). Lines of editions that no longer exist are dropped. */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async getCart(ref: order.CartRef): Promise<order.Cart> {
    const cart = await this.prisma.db.cart.findUnique({ where: cartKey(ref), include: itemsInOrder });
    if (!cart) return cartOf([]);
    const { lines, gone } = await priceLines(this.products, cart.items);
    if (gone.length) await this.prisma.db.cartItem.deleteMany({ where: { cartId: cart.id, variantId: { in: gone } } });
    return cartOf(lines);
  }

  /** The edition must exist, be on sale and have a copy left; the line grows by `quantity`, up to CART_MAX_QUANTITY. */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async addCartItem(req: order.CartItemRequest): Promise<order.Cart> {
    const { variantId, quantity } = parse(addCartItemSchema, { variantId: req.variantId, quantity: req.quantity });
    const key = cartKey(req.cart);
    const line = await this.saleable(variantId, quantity);
    if (line.issue === "OUT_OF_STOCK") throw rpcError(status.FAILED_PRECONDITION, "This edition is out of stock", { error: "OUT_OF_STOCK" });
    await this.prisma.db.$transaction(async (tx) => {
      const cart = await touch(tx, key);
      await this.roomFor(tx, cart.id, variantId);
      // One statement, so concurrent adds never lose a copy nor pass the cap.
      await tx.$executeRaw`
        INSERT INTO orders."CartItem" (id, "cartId", "variantId", quantity) VALUES (uuidv7()::text, ${cart.id}, ${variantId}, ${quantity}::int)
        ON CONFLICT ("cartId", "variantId") DO UPDATE SET quantity = LEAST("CartItem".quantity + EXCLUDED.quantity, ${CART_MAX_QUANTITY}::int)`;
    });
    return this.getCart(req.cart!);
  }

  /** Sets the line's quantity (0 removes it). Lowering a line short of stock is allowed; the cart shows the issue. */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async setCartItem(req: order.CartItemRequest): Promise<order.Cart> {
    requireField(req.variantId, "variantId");
    const { quantity } = parse(setCartItemSchema, { quantity: req.quantity });
    const key = cartKey(req.cart);
    const { variantId } = req;
    if (quantity === 0) {
      await this.prisma.db.cartItem.deleteMany({ where: { variantId, cart: key } });
      return this.getCart(req.cart!);
    }
    await this.saleable(variantId, quantity);
    await this.prisma.db.$transaction(async (tx) => {
      const cart = await touch(tx, key);
      await this.roomFor(tx, cart.id, variantId);
      await tx.cartItem.upsert({ where: { cartId_variantId: { cartId: cart.id, variantId } }, create: { cartId: cart.id, variantId, quantity }, update: { quantity } });
    });
    return this.getCart(req.cart!);
  }

  /**
   * After sign-in: the guest's lines move into the user's cart (quantities added, capped at CART_MAX_QUANTITY; when the
   * cart is full the user's own lines win) and the guest cart is deleted. Merging again (or a guest token with no cart) is a no-op.
   */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async mergeGuestCart(req: order.MergeCartRequest): Promise<order.Cart> {
    requireField(req.userId, "userId");
    requireField(req.guestToken, "guestToken");
    await this.prisma.db.$transaction(async (tx) => {
      const guest = await tx.cart.findUnique({ where: { guestTokenHash: sha256(req.guestToken) }, include: { items: true } });
      if (!guest) return;
      // Deleting claims the guest cart: a concurrent merge of the same cart waits here, then finds nothing to delete.
      if (!(await tx.cart.deleteMany({ where: { id: guest.id } })).count) return;
      const mine = await touch(tx, { userId: req.userId });
      const qty = new Map((await tx.cartItem.findMany({ where: { cartId: mine.id } })).map((i) => [i.variantId, i.quantity]));
      for (const g of [...guest.items].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
        if (!qty.has(g.variantId) && qty.size >= CART_MAX_LINES) continue;
        const quantity = Math.min((qty.get(g.variantId) ?? 0) + g.quantity, CART_MAX_QUANTITY);
        qty.set(g.variantId, quantity);
        await tx.cartItem.upsert({
          where: { cartId_variantId: { cartId: mine.id, variantId: g.variantId } },
          create: { cartId: mine.id, variantId: g.variantId, quantity },
          update: { quantity },
        });
      }
    });
    return this.getCart({ userId: req.userId });
  }

  /** NOT_FOUND for an unknown edition, FAILED_PRECONDITION when it is no longer sold. */
  private async saleable(variantId: string, quantity: number) {
    const [d] = (await remote(this.products.getVariantsByIds({ ids: [variantId] }))).items;
    if (!d) throw rpcError(status.NOT_FOUND, "Edition not found");
    const line = cartLine({ variantId, quantity }, d);
    if (line.issue === "UNAVAILABLE") throw rpcError(status.FAILED_PRECONDITION, "This edition is no longer sold", { error: "EDITION_UNAVAILABLE" });
    return line;
  }

  /** A new line needs room (CART_MAX_LINES). */
  private async roomFor(tx: Tx, cartId: string, variantId: string) {
    const lines = await tx.cartItem.findMany({ where: { cartId }, select: { variantId: true } });
    if (lines.length >= CART_MAX_LINES && !lines.some((l) => l.variantId === variantId))
      throw rpcError(status.FAILED_PRECONDITION, `A cart holds at most ${CART_MAX_LINES} different editions`, { error: "CART_FULL", max: CART_MAX_LINES });
  }
}

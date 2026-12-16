import { Body, Controller, Delete, Get, Header, HttpCode, Inject, type OnModuleInit, Param, Patch, Post, Put, Query } from "@nestjs/common";
import type { ClientGrpc } from "@nestjs/microservices";
import {
  addressSchema,
  bulkShippingRateSchema,
  createLocationSchema,
  listLocationsQuerySchema,
  shippingQuoteSchema,
  updateLocationSchema,
  upsertShippingRateSchema,
  type z,
} from "@repo/contracts";
import { order } from "@repo/proto";
import { firstValueFrom } from "rxjs";
import { type AuthedUser, CurrentUser, Public, Roles } from "./auth.guard";
import { ZodPipe } from "./zod.pipe";

// The tree changes rarely (an admin adding a quarter shows up within 5 minutes).
const LOCATIONS_CACHE = "public, max-age=300, stale-while-revalidate=3600";

/** Base of the controllers that call order-service. */
export abstract class OrderClient implements OnModuleInit {
  protected orders!: order.OrderServiceClient;

  constructor(private readonly client: ClientGrpc) {}

  onModuleInit() {
    this.orders = this.client.getService<order.OrderServiceClient>(order.ORDER_SERVICE_NAME);
  }
}

/** Cascading selects and the shipping quote: no login (U4, the fee shows before sign-in). */
@Public()
@Controller()
export class LocationsController extends OrderClient {
  constructor(@Inject("order") client: ClientGrpc) {
    super(client);
  }

  /** No parentId: [Cameroun]; parentId: its active children; parentId + level: every active descendant at that level. */
  @Get("locations")
  @Header("Cache-Control", LOCATIONS_CACHE)
  list(@Query(new ZodPipe(listLocationsQuerySchema)) q: z.output<typeof listLocationsQuerySchema>) {
    return firstValueFrom(this.orders.listLocations(q));
  }

  /** Root first: pre-fills the selects of a saved address. */
  @Get("locations/:id/path")
  @Header("Cache-Control", LOCATIONS_CACHE)
  path(@Param("id") id: string) {
    return firstValueFrom(this.orders.getLocationPath({ id }));
  }

  /** POST (an address in the body): not cacheable, and rates must apply as soon as an admin changes them. */
  @Post("shipping/quote")
  @HttpCode(200)
  quote(@Body(new ZodPipe(shippingQuoteSchema)) b: z.output<typeof shippingQuoteSchema>) {
    return firstValueFrom(this.orders.getShippingQuote(b));
  }
}

/** The signed-in user's address book (F07). The user id is always the token subject, never a body field. */
@Controller("me/addresses")
export class AddressBookController extends OrderClient {
  constructor(@Inject("order") client: ClientGrpc) {
    super(client);
  }

  @Get()
  list(@CurrentUser() user: AuthedUser) {
    return firstValueFrom(this.orders.listAddresses({ userId: user.id }));
  }

  @Get(":id")
  get(@CurrentUser() user: AuthedUser, @Param("id") id: string) {
    return firstValueFrom(this.orders.getAddress({ id, userId: user.id }));
  }

  @Post()
  create(@CurrentUser() user: AuthedUser, @Body(new ZodPipe(addressSchema)) b: z.output<typeof addressSchema>) {
    return firstValueFrom(this.orders.createAddress({ ...b, id: undefined, userId: user.id }));
  }

  /** Full replacement (the whole form). */
  @Put(":id")
  update(@CurrentUser() user: AuthedUser, @Param("id") id: string, @Body(new ZodPipe(addressSchema)) b: z.output<typeof addressSchema>) {
    return firstValueFrom(this.orders.updateAddress({ ...b, id, userId: user.id }));
  }

  @Delete(":id")
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthedUser, @Param("id") id: string) {
    await firstValueFrom(this.orders.deleteAddress({ id, userId: user.id }));
  }

  @Post(":id/default")
  @HttpCode(200)
  setDefault(@CurrentUser() user: AuthedUser, @Param("id") id: string) {
    return firstValueFrom(this.orders.setDefaultAddress({ id, userId: user.id }));
  }
}

/**
 * Shipping manager (§11.6, /admin/shipping): rates and the location tree. ADMIN only: shipping fees are money the
 * customer pays, and the plan's G6 gives INVENTORY_MANAGER stock and books, not pricing of delivery.
 */
@Roles("ADMIN")
@Controller("admin")
export class AdminShippingController extends OrderClient {
  constructor(@Inject("order") client: ClientGrpc) {
    super(client);
  }

  @Get("shipping-tree")
  tree() {
    return firstValueFrom(this.orders.listShippingTree({}));
  }

  @Put("shipping-rates")
  upsertRate(@CurrentUser() actor: AuthedUser, @Body(new ZodPipe(upsertShippingRateSchema)) b: z.output<typeof upsertShippingRateSchema>) {
    return firstValueFrom(this.orders.upsertShippingRate({ ...b, actorId: actor.id }));
  }

  /** The node falls back to its nearest ancestor's rate (409 for the national default). */
  @Delete("shipping-rates/:locationId")
  @HttpCode(204)
  async deleteRate(@CurrentUser() actor: AuthedUser, @Param("locationId") locationId: string) {
    await firstValueFrom(this.orders.deleteShippingRate({ locationId, actorId: actor.id }));
  }

  @Post("shipping-rates/bulk")
  @HttpCode(200)
  bulk(@CurrentUser() actor: AuthedUser, @Body(new ZodPipe(bulkShippingRateSchema)) b: z.output<typeof bulkShippingRateSchema>) {
    return firstValueFrom(this.orders.setRateForChildren({ ...b, actorId: actor.id }));
  }

  @Post("locations")
  createLocation(@CurrentUser() actor: AuthedUser, @Body(new ZodPipe(createLocationSchema)) b: z.output<typeof createLocationSchema>) {
    return firstValueFrom(this.orders.createLocation({ ...b, actorId: actor.id }));
  }

  /** REST null (clear the English name) -> proto "" (see order.proto). */
  @Patch("locations/:id")
  updateLocation(@CurrentUser() actor: AuthedUser, @Param("id") id: string, @Body(new ZodPipe(updateLocationSchema)) b: z.output<typeof updateLocationSchema>) {
    return firstValueFrom(this.orders.updateLocation({ ...b, nameEn: b.nameEn === null ? "" : b.nameEn, id, actorId: actor.id }));
  }

  /** Only an unused admin-added node; otherwise 409 (deactivate it with PATCH isActive:false). */
  @Delete("locations/:id")
  @HttpCode(204)
  async deleteLocation(@CurrentUser() actor: AuthedUser, @Param("id") id: string) {
    await firstValueFrom(this.orders.deleteLocation({ id, actorId: actor.id }));
  }
}

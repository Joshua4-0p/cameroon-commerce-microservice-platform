import { Controller } from "@nestjs/common";
import { GrpcMethod } from "@nestjs/microservices";
import { status } from "@grpc/grpc-js";
import { addressSchema, MAX_ADDRESSES_PER_USER } from "@repo/contracts";
import { Prisma } from "@repo/database";
import { order } from "@repo/proto";
import { isWriteConflict, PrismaService } from "@repo/service-kit";
import { parse, requireField, rpcError, toLocation, type Tx } from "./common";
import { resolveLocation } from "./shipping";

const include = { region: true, division: true, subdivision: true, city: true, quarter: true } as const;
type Row = Prisma.AddressGetPayload<{ include: typeof include }>;

const toAddress = (a: Row): order.Address => ({
  id: a.id,
  label: a.label ?? undefined,
  recipientName: a.recipientName,
  recipientPhone: a.recipientPhone,
  region: toLocation(a.region),
  division: toLocation(a.division),
  subdivision: a.subdivision ? toLocation(a.subdivision) : undefined,
  city: toLocation(a.city),
  quarter: a.quarter ? toLocation(a.quarter) : undefined,
  quarterText: a.quarterText ?? undefined,
  landmark: a.landmark,
  isDefault: a.isDefault,
  createdAt: a.createdAt.toISOString(),
  updatedAt: a.updatedAt.toISOString(),
});

/** The partial unique index (one default per user) caught two concurrent default changes, or Postgres saw a deadlock. */
const raced = (e: unknown) => {
  if ((e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") || isWriteConflict(e))
    throw rpcError(status.FAILED_PRECONDITION, "Your addresses were changed at the same time elsewhere; try again");
  throw e;
};

/** Every lookup is by (id, userId): another customer's address is simply NOT_FOUND (no IDOR, no existence leak). */
async function owned(tx: Tx, id: string, userId: string) {
  const a = await tx.address.findFirst({ where: { id, userId } });
  if (!a) throw rpcError(status.NOT_FOUND, "Address not found");
  return a;
}

const clearDefault = (tx: Tx, userId: string) => tx.address.updateMany({ where: { userId, isDefault: true }, data: { isDefault: false } });

/** Validates the fields, the location chain and active places; returns the columns to store (ids normalised by the tree) and the shipping walk. */
export async function addressData(tx: Tx, req: order.AddressInput) {
  const { isDefault, ...input } = parse(addressSchema, { ...req, id: undefined, userId: undefined });
  const ids = await resolveLocation(tx, input);
  // A new or edited address only takes places that are still served; saved ones keep working (the quote skips inactive nodes).
  const picked = { regionId: ids.regionId, divisionId: ids.divisionId, subdivisionId: ids.subdivisionId, cityId: ids.cityId, quarterId: ids.quarterId };
  const inactive = new Set(
    (await tx.location.findMany({ where: { id: { in: Object.values(picked).filter((id) => id !== undefined) }, isActive: false }, select: { id: true } })).map((l) => l.id),
  );
  const off = Object.entries(picked).find(([, id]) => id && inactive.has(id));
  if (off) throw rpcError(status.INVALID_ARGUMENT, `${off[0]}: this place is no longer available, pick another one`, { fields: { [off[0]]: "PLACE_UNAVAILABLE" } });
  return {
    isDefault,
    chain: ids.chain,
    data: {
      label: input.label ?? null,
      recipientName: input.recipientName,
      recipientPhone: input.recipientPhone,
      landmark: input.landmark,
      regionId: ids.regionId,
      divisionId: ids.divisionId!,
      subdivisionId: ids.subdivisionId ?? null,
      cityId: ids.cityId!,
      quarterId: ids.quarterId ?? null,
      quarterText: ids.quarterText ?? null,
    },
  };
}

// Address book (F07). user_id is the verified token subject, set by the gateway; it never comes from a request body.
@Controller()
export class AddressController
  implements Pick<order.OrderServiceController, "listAddresses" | "getAddress" | "createAddress" | "updateAddress" | "deleteAddress" | "setDefaultAddress">
{
  constructor(private readonly prisma: PrismaService) {}

  /** Default first, then newest. */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async listAddresses(req: order.UserRef): Promise<order.AddressList> {
    requireField(req.userId, "userId");
    const rows = await this.prisma.db.address.findMany({ where: { userId: req.userId }, include, orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }] });
    return { items: rows.map(toAddress) };
  }

  /** Phase 5 checkout reads the chosen address with this (id + the buyer's id). */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async getAddress(req: order.AddressRef): Promise<order.Address> {
    requireField(req.userId, "userId");
    const a = await this.prisma.db.address.findFirst({ where: { id: req.id, userId: req.userId }, include });
    if (!a) throw rpcError(status.NOT_FOUND, "Address not found");
    return toAddress(a);
  }

  /** The first address becomes the default. */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async createAddress(req: order.AddressInput): Promise<order.Address> {
    requireField(req.userId, "userId");
    return toAddress(
      await this.prisma.db
        .$transaction(async (tx) => {
          const count = await tx.address.count({ where: { userId: req.userId } });
          if (count >= MAX_ADDRESSES_PER_USER) throw rpcError(status.FAILED_PRECONDITION, `At most ${MAX_ADDRESSES_PER_USER} addresses`, { error: "ADDRESS_BOOK_FULL", max: MAX_ADDRESSES_PER_USER });
          const { isDefault, data } = await addressData(tx, req);
          const makeDefault = isDefault || count === 0;
          if (makeDefault) await clearDefault(tx, req.userId);
          return tx.address.create({ data: { ...data, userId: req.userId, isDefault: makeDefault }, include });
        })
        .catch(raced),
    );
  }

  /** Full replacement. isDefault true makes it the default; false never unsets it (pick another default instead). */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async updateAddress(req: order.AddressInput): Promise<order.Address> {
    requireField(req.userId, "userId");
    requireField(req.id ?? "", "id");
    return toAddress(
      await this.prisma.db
        .$transaction(async (tx) => {
          const before = await owned(tx, req.id!, req.userId);
          const { isDefault, data } = await addressData(tx, req);
          if (isDefault && !before.isDefault) await clearDefault(tx, req.userId);
          return tx.address.update({ where: { id: before.id }, data: { ...data, isDefault: before.isDefault || isDefault }, include });
        })
        .catch(raced),
    );
  }

  /** Deleting the default promotes the newest remaining address. */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async deleteAddress(req: order.AddressRef): Promise<order.Empty> {
    requireField(req.userId, "userId");
    await this.prisma.db.$transaction(async (tx) => {
      const before = await owned(tx, req.id, req.userId);
      await tx.address.delete({ where: { id: before.id } });
      if (!before.isDefault) return;
      const next = await tx.address.findFirst({ where: { userId: req.userId }, orderBy: { createdAt: "desc" } });
      if (next) await tx.address.update({ where: { id: next.id }, data: { isDefault: true } });
    }).catch(raced); // promoting the next default can collide with a concurrent set-default
    return {};
  }

  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async setDefaultAddress(req: order.AddressRef): Promise<order.Address> {
    requireField(req.userId, "userId");
    return toAddress(
      await this.prisma.db
        .$transaction(async (tx) => {
          const before = await owned(tx, req.id, req.userId);
          await clearDefault(tx, req.userId);
          return tx.address.update({ where: { id: before.id }, data: { isDefault: true }, include });
        })
        .catch(raced),
    );
  }
}

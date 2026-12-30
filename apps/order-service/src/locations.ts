import { Controller } from "@nestjs/common";
import { GrpcMethod } from "@nestjs/microservices";
import { status } from "@grpc/grpc-js";
import { CREATABLE_LOCATION_LEVELS, createLocationSchema, listLocationsQuerySchema, PARENT_LEVELS, updateLocationSchema } from "@repo/contracts";
import { Prisma } from "@repo/database";
import { order } from "@repo/proto";
import { PrismaService } from "@repo/service-kit";
import { bySortThenName, descendantIds, parse, pathOf, requireField, rpcError, slugify, toLocation, writeAudit } from "./common";

const taken = (e: unknown) => {
  if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002")
    throw rpcError(status.ALREADY_EXISTS, "A location with this name already exists here");
  throw e;
};
const slugOf = (name: string) => {
  const slug = slugify(name);
  if (!slug) throw rpcError(status.INVALID_ARGUMENT, "name: use letters or digits");
  return slug;
};

// Reads are public (cascading selects, active nodes only). Writes: the gateway checks the ADMIN role; each is audited (F24).
@Controller()
export class LocationController
  implements Pick<order.OrderServiceController, "listLocations" | "getLocationPath" | "createLocation" | "updateLocation" | "deleteLocation">
{
  constructor(private readonly prisma: PrismaService) {}

  /** No parent: [the root]. A parent: its active children. A parent + level: every active descendant at that level. */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async listLocations(req: order.ListLocationsRequest): Promise<order.LocationList> {
    const { parentId, level } = parse(listLocationsQuerySchema, req);
    const db = this.prisma.db;
    const where = !parentId
      ? { parentId: null, level: "COUNTRY" as const }
      : level
        ? { id: { in: await descendantIds(db, parentId, level, true) } }
        : { parentId };
    const rows = await db.location.findMany({ where: { ...where, isActive: true } });
    return { items: rows.sort(bySortThenName).map(toLocation) };
  }

  /** Root first. Lets a form pre-fill its selects from a saved node. */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async getLocationPath(req: order.LocationRef): Promise<order.LocationList> {
    const path = await pathOf(this.prisma.db, req.id);
    if (!path.length) throw rpcError(status.NOT_FOUND, "Unknown location");
    return { items: path.map(toLocation) };
  }

  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async createLocation(req: order.CreateLocationRequest): Promise<order.Location> {
    requireField(req.actorId, "actorId");
    const input = parse(createLocationSchema, { ...req, actorId: undefined });
    const slug = slugOf(input.name);
    return toLocation(
      await this.prisma.db
        .$transaction(async (tx) => {
          const parent = await tx.location.findUnique({ where: { id: input.parentId } });
          if (!parent) throw rpcError(status.INVALID_ARGUMENT, "Unknown parent location");
          if (!PARENT_LEVELS[input.level].includes(parent.level))
            throw rpcError(status.INVALID_ARGUMENT, `A ${input.level} goes under a ${PARENT_LEVELS[input.level].join(" or ")}, not a ${parent.level}`);
          const created = await tx.location.create({ data: { ...input, slug } });
          await writeAudit(tx, { actorId: req.actorId, action: "location.create", entity: "Location", entityId: created.id, after: created });
          return created;
        })
        .catch(taken),
    );
  }

  /** Rename, English name, order, (de)activate. Deactivating hides the node from pickers and ignores its rate; nothing is deleted. */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async updateLocation(req: order.UpdateLocationRequest): Promise<order.Location> {
    requireField(req.actorId, "actorId");
    const input = parse(updateLocationSchema, { name: req.name, nameEn: req.nameEn, sortOrder: req.sortOrder, isActive: req.isActive });
    return toLocation(
      await this.prisma.db
        .$transaction(async (tx) => {
          const before = await tx.location.findUnique({ where: { id: req.id } });
          if (!before) throw rpcError(status.NOT_FOUND, "Unknown location");
          if (before.level === "COUNTRY" && input.isActive === false) throw rpcError(status.FAILED_PRECONDITION, "The country cannot be deactivated");
          const after = await tx.location.update({ where: { id: req.id }, data: { ...input, ...(input.name && { slug: slugOf(input.name) }) } });
          const action = before.isActive === after.isActive ? "location.update" : after.isActive ? "location.activate" : "location.deactivate";
          await writeAudit(tx, { actorId: req.actorId, action, entity: "Location", entityId: req.id, before, after });
          return after;
        })
        .catch(taken),
    );
  }

  /** Only an admin-added node nothing points at (a typo); anything else is deactivated instead. */
  @GrpcMethod(order.ORDER_SERVICE_NAME)
  async deleteLocation(req: order.DeleteLocationRequest): Promise<order.Empty> {
    requireField(req.actorId, "actorId");
    await this.prisma.db.$transaction(async (tx) => {
      const before = await tx.location.findUnique({
        where: { id: req.id },
        include: {
          shippingRate: true,
          _count: { select: { children: true, regionOf: true, divisionOf: true, subdivisionOf: true, cityOf: true, quarterOf: true } },
        },
      });
      if (!before) throw rpcError(status.NOT_FOUND, "Unknown location");
      if (!(CREATABLE_LOCATION_LEVELS as readonly string[]).includes(before.level))
        throw rpcError(status.FAILED_PRECONDITION, "Regions and divisions are official: deactivate instead");
      const { _count, shippingRate, ...node } = before;
      if (shippingRate || Object.values(_count).some(Boolean))
        throw rpcError(status.FAILED_PRECONDITION, "This location has places, a rate or saved addresses under it: deactivate it instead");
      await tx.location.delete({ where: { id: req.id } });
      await writeAudit(tx, { actorId: req.actorId, action: "location.delete", entity: "Location", entityId: req.id, before: node });
    });
    return {};
  }
}

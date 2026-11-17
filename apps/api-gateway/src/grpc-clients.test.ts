import { loadSync, type MethodDefinition } from "@grpc/proto-loader";
import { type ProtoName, protoPath } from "@repo/proto";
import { describe, expect, it } from "vitest";
import { GRPC_LOADER } from "./grpc-clients";

/** Encodes a response the way a service does and decodes it the way the gateway's client does. */
const roundTrip = (proto: ProtoName, service: string, method: string, response: object) => {
  const m = loadSync(protoPath(proto), GRPC_LOADER)[`${proto}.${service}`] as Record<string, MethodDefinition<unknown, unknown>>;
  return m[method].responseDeserialize(m[method].responseSerialize(response)) as Record<string, unknown>;
};

describe("gateway gRPC decoding", () => {
  it("proto3 optional fields come back as plain keys, without synthetic `_field` oneof keys", () => {
    const out = roundTrip("order", "OrderService", "GetLocationPath", {
      items: [
        { id: "dla", name: "Douala", nameEn: "Douala (EN)", level: "CITY", parentId: "wouri", isActive: true, sortOrder: 1 },
        { id: "cm", name: "Cameroun", level: "COUNTRY", isActive: true },
      ],
    });
    expect(JSON.stringify(out)).not.toContain('"_');
    expect(out.items).toEqual([
      { id: "dla", name: "Douala", nameEn: "Douala (EN)", level: "CITY", parentId: "wouri", isActive: true, sortOrder: 1 },
      { id: "cm", name: "Cameroun", level: "COUNTRY", isActive: true, sortOrder: 0 }, // unset optionals stay absent
    ]);
  });

  it("optional message fields too (shipping tree), and int64 money is a number", () => {
    const out = roundTrip("order", "OrderService", "ListShippingTree", {
      nodes: [{ location: { id: "cm", name: "Cameroun", level: "COUNTRY", isActive: true }, rate: { locationId: "cm", feeXaf: 3000, etaMinDays: 3, etaMaxDays: 7, isActive: true } }],
    });
    expect(JSON.stringify(out)).not.toContain('"_');
    expect(out.nodes).toEqual([expect.objectContaining({ rate: expect.objectContaining({ feeXaf: 3000 }) })]);
    expect(out.nodes).not.toEqual([expect.objectContaining({ effective: expect.anything() })]);
  });

  it("a real oneof (chat, Phase 8) keeps only the member that is set, as in the generated types", () => {
    const out = roundTrip("chat", "ChatService", "Connect", { message: { id: "m1", body: "Bonjour" } });
    expect(Object.keys(out)).toEqual(["message"]);
    expect(out.message).toMatchObject({ id: "m1", body: "Bonjour" });
  });
});

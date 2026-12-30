import { Controller, Get, Res } from "@nestjs/common";
import { credentials, loadPackageDefinition, type ServiceClientConstructor } from "@grpc/grpc-js";
import { loadSync } from "@grpc/proto-loader";
import { protoPath as healthProtoPath } from "grpc-health-check";
import { Public } from "./auth.guard";
import { serviceUrls } from "./grpc-clients";

const healthPkg = loadPackageDefinition(loadSync(healthProtoPath, { enums: String })) as unknown as {
  grpc: { health: { v1: { Health: ServiceClientConstructor } } };
};
const { Health } = healthPkg.grpc.health.v1;

/** One service's `grpc.health.v1` status ("SERVING", "NOT_SERVING", ...), or "DOWN" when unreachable. */
export function checkGrpcHealth(url: string, timeoutMs = 2000): Promise<string> {
  const client = new Health(url, credentials.createInsecure());
  return new Promise((resolve) => {
    client.check({ service: "" }, { deadline: Date.now() + timeoutMs }, (err: Error | null, res?: { status: string }) => {
      client.close();
      resolve(err || !res ? "DOWN" : res.status);
    });
  });
}

/** Checks every service in parallel; ready only when all report SERVING. */
export async function readiness(urls: Record<string, string>, check = checkGrpcHealth) {
  const results = await Promise.all(Object.entries(urls).map(async ([name, url]) => [name, await check(url)] as const));
  const ready = results.every(([, s]) => s === "SERVING");
  return { status: ready ? "ok" : "unavailable", services: Object.fromEntries(results) };
}

@Public()
@Controller("health")
export class HealthController {
  /** Liveness: the gateway process is up. */
  @Get()
  check() {
    return { status: "ok", service: "api-gateway" };
  }

  /** Readiness: every microservice answers its gRPC health check SERVING: process up, database and broker reachable (probed every 15 s; Redis is not). 503 otherwise. */
  @Get("ready")
  async ready(@Res({ passthrough: true }) res: { status(code: number): unknown }) {
    const report = await readiness(serviceUrls());
    if (report.status !== "ok") res.status(503);
    return report;
  }
}

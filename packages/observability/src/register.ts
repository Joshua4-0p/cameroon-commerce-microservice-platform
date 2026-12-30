// Side-effect module, imported FIRST by every main.ts (`import "@repo/observability/register"`): loads the repo-root
// .env (local dev; containers get their env injected), then starts OpenTelemetry tracing when an exporter is configured.
// It must run before @grpc/grpc-js, http and express are loaded so their instrumentation can patch them.
try {
  process.loadEnvFile("../../.env");
} catch {
  // no .env file: env is injected
}

/**
 * Tracing (R8) is OFF unless OTEL_EXPORTER_OTLP_ENDPOINT (or OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) is set, e.g.
 * http://localhost:4318 for a local collector or Jaeger. Spans: incoming/outgoing HTTP and gRPC calls; the W3C
 * traceparent travels in gRPC metadata, so a request is one trace across the gateway and the services. Service name:
 * OTEL_SERVICE_NAME, default SERVICE_NAME (set in the images) or the package name. Metrics and logs exporters stay off (logs are pino JSON on stdout).
 */
if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT || process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT) {
  process.env.OTEL_SERVICE_NAME ??= process.env.SERVICE_NAME ?? process.env.npm_package_name;
  process.env.OTEL_METRICS_EXPORTER ??= "none";
  process.env.OTEL_LOGS_EXPORTER ??= "none";
  /* eslint-disable @typescript-eslint/no-require-imports -- loaded only when tracing is on */
  const { NodeSDK } = require("@opentelemetry/sdk-node") as typeof import("@opentelemetry/sdk-node");
  const { HttpInstrumentation } = require("@opentelemetry/instrumentation-http") as typeof import("@opentelemetry/instrumentation-http");
  const { GrpcInstrumentation } = require("@opentelemetry/instrumentation-grpc") as typeof import("@opentelemetry/instrumentation-grpc");
  /* eslint-enable @typescript-eslint/no-require-imports */
  const sdk = new NodeSDK({ instrumentations: [new HttpInstrumentation(), new GrpcInstrumentation()] });
  sdk.start();
  const stop = () => void sdk.shutdown().catch(() => {});
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}

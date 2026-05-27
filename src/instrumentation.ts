import { registerOTel } from "@vercel/otel";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";
import {
  ConsoleSpanExporter,
  SimpleSpanProcessor,
} from "@opentelemetry/sdk-trace-node";

registerOTel({
  serviceName: process.env.OTEL_SERVICE_NAME ?? "esbuild-otel-repro",
  attributes: {
    "deployment.environment.name":
      process.env.VERCEL_ENV ?? process.env.NODE_ENV ?? "development",
  },
  instrumentations: [new PgInstrumentation()],
  spanProcessors: [new SimpleSpanProcessor(new ConsoleSpanExporter())],
});

import "../instrumentation.js";

import { drizzle } from "drizzle-orm/node-postgres";
import { trace } from "@opentelemetry/api";

import { usersTable } from "../db/schema.js";

const db = drizzle(process.env.DATABASE_URL!);
const tracer = trace.getTracer("custom-tracer");

export async function GET(req: Request) {
  console.info("db api request received");
  const span = tracer.startSpan("esot.db");
  span.setAttributes({ method: req.method });

  return db
    .select({ name: usersTable.name, email: usersTable.email })
    .from(usersTable)
    .then((rows) => {
      console.info("query complete", { row_count: rows.length });
      return Response.json({ users: rows });
    })
    .catch((error) => {
      console.error("endpoint failed", error);
      return Response.json(
        { err_msg: "endpoint_failed", error: String(error) },
        { status: 500 },
      );
    })
    .finally(() => {
      span.end();
    });
}

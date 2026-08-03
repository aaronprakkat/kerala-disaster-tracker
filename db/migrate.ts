/**
 * Migration runner for Kerala Disaster Tracker.
 *
 * Reads db/schema.sql as plain text and executes it against DATABASE_URL.
 *
 * Usage:
 *   DATABASE_URL="postgres://..." npx tsx db/migrate.ts
 */

import "dotenv/config";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "pg";

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL environment variable is required");
  }

  const schema = readFileSync(join(__dirname, "schema.sql"), "utf-8");

  const client = new Client({ connectionString });
  await client.connect();

  try {
    await client.query(schema);
    console.log("Migration complete.");
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

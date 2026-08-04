import "dotenv/config";
import { Pool, type PoolClient } from "pg";

/**
 * Shared connection pool, created once per server process and reused across
 * every request. A fresh `new Client().connect()` per request was measured
 * at 1.8-6.8s of TCP+TLS+auth handshake to Neon on every single API call —
 * the dominant cost in the route-check endpoint, well above the actual
 * query time. `pool.query(...)` reuses an already-open connection from the
 * pool whenever one is free, paying that handshake cost only when the pool
 * needs to open a new connection (e.g. under concurrent load), not on
 * every request.
 */
function createPool(): Pool {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL environment variable is required");
  }
  return new Pool({ connectionString });
}

// Reuse the pool across Next.js dev-mode hot reloads too (module state
// otherwise resets on every edit, defeating the point of pooling in dev).
declare global {
  var __pgPool: Pool | undefined;
}

export const pool = globalThis.__pgPool ?? createPool();
if (process.env.NODE_ENV !== "production") {
  globalThis.__pgPool = pool;
}

/**
 * Checks out a client and reports how long that took, separate from
 * whatever query the caller runs on it — the number we actually care about
 * when verifying the pool is being reused across warm serverless
 * invocations rather than opening a fresh Neon connection every time.
 */
export async function connectTimed(): Promise<{ client: PoolClient; connectMs: number }> {
  const start = Date.now();
  const client = await pool.connect();
  return { client, connectMs: Date.now() - start };
}

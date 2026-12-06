import { DATABASE_URL, IS_POSTGRES } from "./config.js";
import { PrismaClient } from "./generated/prisma/client.js";

/**
 * PostgreSQL in production, SQLite in local development. The generated client must match:
 * `prisma generate` picks the schema from DATABASE_URL (see prisma.config.ts).
 * Adapters are imported on demand so production never loads the native SQLite driver.
 */
async function createAdapter() {
  if (IS_POSTGRES) {
    const { PrismaPg } = await import("@prisma/adapter-pg");
    return new PrismaPg({ connectionString: DATABASE_URL, max: 10 });
  }
  const { PrismaBetterSqlite3 } = await import("@prisma/adapter-better-sqlite3");
  return new PrismaBetterSqlite3({ url: DATABASE_URL });
}

export const prisma = new PrismaClient({ adapter: await createAdapter() });

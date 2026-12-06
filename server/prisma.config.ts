import "dotenv/config";
import { defineConfig } from "prisma/config";

// SQLite for local development, PostgreSQL in production: the schema and migrations are
// chosen from DATABASE_URL. Edit prisma/schema.prisma, then run `npm run db:sync-schema`
// to copy the models into prisma/postgres/schema.prisma.
const url = process.env.DATABASE_URL ?? "file:./prisma/dev.db";
const postgres = /^postgres(ql)?:\/\//i.test(url);

export default defineConfig({
  schema: postgres ? "prisma/postgres/schema.prisma" : "prisma/schema.prisma",
  migrations: { path: postgres ? "prisma/postgres/migrations" : "prisma/migrations" },
  datasource: { url },
});

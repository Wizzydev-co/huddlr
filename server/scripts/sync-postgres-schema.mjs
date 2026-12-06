// Writes prisma/postgres/schema.prisma from prisma/schema.prisma (the SQLite one used locally),
// swapping only the provider and the generated client's path. Run after changing the models.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const source = readFileSync(new URL("../prisma/schema.prisma", import.meta.url), "utf8");
const out = source
  .replace(/^(\/\/.*\r?\n)+\s*/, "")
  .replace('provider = "sqlite"', 'provider = "postgresql"')
  .replace('output              = "../src/generated/prisma"', 'output              = "../../src/generated/prisma"');
if (!out.includes('provider = "postgresql"') || !out.includes("../../src/generated/prisma")) {
  console.error("Couldn't convert the schema: the datasource or generator block changed shape.");
  process.exit(1);
}
const header = "// GENERATED from ../schema.prisma by `npm run db:sync-schema`. Edit that file, not this one.\n// PostgreSQL schema used in production (DATABASE_URL=postgresql://…).\n\n";
mkdirSync(new URL("../prisma/postgres/", import.meta.url), { recursive: true });
writeFileSync(new URL("../prisma/postgres/schema.prisma", import.meta.url), header + out);
console.log("Wrote prisma/postgres/schema.prisma");

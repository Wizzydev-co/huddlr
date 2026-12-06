import "dotenv/config";
import { randomBytes } from "node:crypto";
import { z } from "zod";

/** Comma-separated list → trimmed, non-empty entries. */
const list = z
  .string()
  .optional()
  .transform((value) => (value ?? "").split(",").map((s) => s.trim()).filter(Boolean));

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  /** Web origins allowed to call the API and open sockets, e.g. "https://huddlr.vercel.app". */
  CLIENT_ORIGINS: list,
  /** Older single-origin setting, still honoured. */
  CLIENT_URL: z.string().optional(),
  DATABASE_URL: z.string().min(1).default("file:./prisma/dev.db"),
  JWT_SECRET: z.string().optional(),
  /** How many proxies sit in front of the server (for client IPs in rate limiting). */
  TRUST_PROXY: z.coerce.number().int().min(0).max(10).optional(),
  /** Serve the built web client from this folder (one service for everything). */
  SERVE_CLIENT: z.string().optional(),

  // ICE (see README → "TURN servers")
  STUN_URLS: z
    .string()
    .default("stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302")
    .transform((value) => value.split(",").map((s) => s.trim()).filter(Boolean)),
  TURN_URLS: list,
  TURN_USERNAME: z.string().optional(),
  TURN_CREDENTIAL: z.string().optional(),
  /** coturn `static-auth-secret`: the server hands out short-lived credentials instead. */
  TURN_SECRET: z.string().optional(),
  TURN_TTL: z.coerce.number().int().min(60).max(7 * 86400).default(86400),
  CLOUDFLARE_TURN_KEY_ID: z.string().optional(),
  CLOUDFLARE_TURN_API_TOKEN: z.string().optional(),
  /** "relay" forces every call through TURN (handy to prove TURN works). */
  ICE_TRANSPORT_POLICY: z.enum(["all", "relay"]).default("all"),
});

const parsed = EnvSchema.safeParse(process.env);
if (!parsed.success) {
  console.error("[config] invalid environment:\n" + z.prettifyError(parsed.error));
  process.exit(1);
}
const env = parsed.data;

export const IS_PRODUCTION = env.NODE_ENV === "production";
export const PORT = env.PORT;
export const DATABASE_URL = env.DATABASE_URL;
export const IS_POSTGRES = /^postgres(ql)?:\/\//i.test(DATABASE_URL);
export const SERVE_CLIENT = env.SERVE_CLIENT;
export const TRUST_PROXY = env.TRUST_PROXY ?? (IS_PRODUCTION ? 1 : 0);

const origins = env.CLIENT_ORIGINS.length ? env.CLIENT_ORIGINS : env.CLIENT_URL ? [env.CLIENT_URL] : [];
if (!origins.length && !IS_PRODUCTION) origins.push("http://localhost:5173");
/** Exact origins (scheme://host[:port]) allowed besides the server's own. */
export const CLIENT_ORIGINS = origins.map((o) => o.replace(/\/+$/, ""));

export const ICE = {
  stunUrls: env.STUN_URLS,
  turnUrls: env.TURN_URLS,
  turnUsername: env.TURN_USERNAME,
  turnCredential: env.TURN_CREDENTIAL,
  turnSecret: env.TURN_SECRET,
  turnTtl: env.TURN_TTL,
  cloudflareKeyId: env.CLOUDFLARE_TURN_KEY_ID,
  cloudflareToken: env.CLOUDFLARE_TURN_API_TOKEN,
  transportPolicy: env.ICE_TRANSPORT_POLICY,
};

function loadJwtSecret(): string {
  const secret = env.JWT_SECRET;
  if (secret && secret !== "change-me" && secret.length >= 32) return secret;
  if (IS_PRODUCTION) {
    console.error("[config] JWT_SECRET must be a random value of at least 32 characters in production.");
    process.exit(1);
  }
  console.warn("[auth] JWT_SECRET is missing or too short; using a random one. Sessions end when the server restarts.");
  return randomBytes(32).toString("base64url");
}
export const JWT_SECRET = loadJwtSecret();

// Production sanity checks: fail fast with a clear message rather than half-working.
if (IS_PRODUCTION) {
  const problems: string[] = [];
  if (!IS_POSTGRES) problems.push("DATABASE_URL should be a PostgreSQL URL (postgresql://…) in production.");
  if (!CLIENT_ORIGINS.length && !SERVE_CLIENT) problems.push("Set CLIENT_ORIGINS to the web client's URL, or SERVE_CLIENT to serve it from here.");
  for (const origin of CLIENT_ORIGINS) {
    if (!/^https:\/\//.test(origin)) problems.push(`CLIENT_ORIGINS entry "${origin}" should use https://.`);
  }
  if (problems.length) {
    console.error("[config] " + problems.join("\n[config] "));
    process.exit(1);
  }
  if (!ICE.turnUrls.length && !ICE.cloudflareKeyId) {
    console.warn("[config] No TURN server configured. Calls between some networks (mobile data, strict NATs) will fail.");
  }
}

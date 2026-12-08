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

  // LiveKit carries the audio and video (see README → "LiveKit").
  /** Your LiveKit server's WebSocket URL, e.g. wss://huddlr-abc123.livekit.cloud */
  LIVEKIT_URL: z.preprocess(
    (value) => (value === "" ? undefined : value),
    z.string().regex(/^wss?:\/\//, "LIVEKIT_URL should start with wss:// (or ws:// locally)").optional(),
  ),
  LIVEKIT_API_KEY: z.string().optional(),
  LIVEKIT_API_SECRET: z.string().optional(),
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

/** LiveKit settings, or null when not configured (calls then have no audio or video). */
export const LIVEKIT =
  env.LIVEKIT_URL && env.LIVEKIT_API_KEY && env.LIVEKIT_API_SECRET
    ? { url: env.LIVEKIT_URL.replace(/\/+$/, ""), apiKey: env.LIVEKIT_API_KEY, apiSecret: env.LIVEKIT_API_SECRET }
    : null;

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
  if (!LIVEKIT) problems.push("Set LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET (calls need a LiveKit server).");
  if (LIVEKIT && !LIVEKIT.url.startsWith("wss://")) problems.push("LIVEKIT_URL should use wss:// in production.");
  if (problems.length) {
    console.error("[config] " + problems.join("\n[config] "));
    process.exit(1);
  }
} else if (!LIVEKIT) {
  console.warn("[config] LiveKit isn't configured: meetings work, but without audio or video. Set LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET in server/.env.");
}

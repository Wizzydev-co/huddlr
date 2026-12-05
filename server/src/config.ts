import "dotenv/config";
import { randomBytes } from "node:crypto";

export const IS_PRODUCTION = process.env.NODE_ENV === "production";
export const PORT = Number(process.env.PORT ?? 4000);
export const CLIENT_URL = process.env.CLIENT_URL ?? "http://localhost:5173";
export const DATABASE_URL = process.env.DATABASE_URL ?? "file:./prisma/dev.db";

function loadJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (secret && secret !== "change-me" && secret.length >= 32) return secret;
  if (IS_PRODUCTION) {
    throw new Error("JWT_SECRET must be set to a random value of at least 32 characters in production.");
  }
  console.warn("[auth] JWT_SECRET is missing or too short; using a random one. Sessions end when the server restarts.");
  return randomBytes(32).toString("base64url");
}

export const JWT_SECRET = loadJwtSecret();

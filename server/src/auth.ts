import bcrypt from "bcryptjs";
import { Router, type NextFunction, type Request, type Response } from "express";
import jwt from "jsonwebtoken";
import { IS_PRODUCTION, JWT_SECRET } from "./config.js";
import { prisma } from "./db.js";
import { rateLimit } from "./rateLimit.js";

/** What the app knows about a signed-in user. Never includes the password hash. */
export interface AuthUser {
  id: string;
  name: string;
  email: string;
}

export const SESSION_COOKIE = "huddlr_session";
const SESSION_DAYS = 7;
const BCRYPT_ROUNDS = 12;
export const MAX_NAME_LENGTH = 40;
const MIN_PASSWORD = 8;
/** bcrypt only uses the first 72 bytes, so refuse longer passwords rather than silently truncating. */
const MAX_PASSWORD_BYTES = 72;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// A fixed hash to compare against when the email is unknown, so both cases take the same time.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", BCRYPT_ROUNDS);

const toAuthUser = ({ id, name, email }: AuthUser): AuthUser => ({ id, name, email });

export function cleanName(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH) : "";
}

/** Reads one cookie from a raw Cookie header. */
export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function signSession(userId: string): string {
  return jwt.sign({}, JWT_SECRET, { subject: userId, expiresIn: `${SESSION_DAYS}d`, algorithm: "HS256" });
}

/** Resolves the user behind a Cookie header, or null for guests and bad or expired sessions. */
export async function userFromCookieHeader(header: string | undefined): Promise<AuthUser | null> {
  const token = readCookie(header, SESSION_COOKIE);
  if (!token) return null;
  let userId: string | undefined;
  try {
    userId = jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"] }).sub as string | undefined;
  } catch {
    return null;
  }
  if (!userId) return null;
  // Look the user up so a deleted account can't keep using an old token.
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, name: true, email: true } });
  return user ?? null;
}

function setSessionCookie(res: Response, userId: string) {
  res.cookie(SESSION_COOKIE, signSession(userId), {
    httpOnly: true,
    sameSite: "lax",
    secure: IS_PRODUCTION,
    path: "/",
    maxAge: SESSION_DAYS * 24 * 60 * 60 * 1000,
  });
}

function clearSessionCookie(res: Response) {
  res.clearCookie(SESSION_COOKIE, { httpOnly: true, sameSite: "lax", secure: IS_PRODUCTION, path: "/" });
}

declare module "express-serve-static-core" {
  interface Request {
    user?: AuthUser | null;
  }
}

/** Attaches req.user (or null) from the session cookie. */
export async function loadUser(req: Request, _res: Response, next: NextFunction) {
  try {
    req.user = await userFromCookieHeader(req.headers.cookie);
    next();
  } catch (err) {
    next(err);
  }
}

export function requireUser(req: Request, res: Response, next: NextFunction) {
  if (!req.user) {
    res.status(401).json({ error: "You need to log in first." });
    return;
  }
  next();
}

// Looser in development so repeated test runs don't lock you out.
const authLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: IS_PRODUCTION ? 20 : 500,
  message: "Too many attempts. Try again in a few minutes.",
});

export const authRouter = Router();

authRouter.post("/register", authLimiter, async (req, res) => {
  const name = cleanName(req.body?.name);
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";

  const fieldErrors: Record<string, string> = {};
  if (!name) fieldErrors.name = "Enter your name.";
  if (!EMAIL_PATTERN.test(email) || email.length > 254) fieldErrors.email = "Enter a valid email address.";
  if (password.length < MIN_PASSWORD) fieldErrors.password = `Use at least ${MIN_PASSWORD} characters.`;
  else if (Buffer.byteLength(password) > MAX_PASSWORD_BYTES) fieldErrors.password = "That password is too long.";
  if (Object.keys(fieldErrors).length) {
    res.status(400).json({ error: "Check the highlighted fields.", fieldErrors });
    return;
  }

  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) {
    res.status(409).json({ error: "An account with that email already exists.", fieldErrors: { email: "Already registered. Log in instead." } });
    return;
  }

  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  try {
    const user = await prisma.user.create({ data: { name, email, passwordHash } });
    setSessionCookie(res, user.id);
    res.status(201).json({ user: toAuthUser(user) });
  } catch (err) {
    // Two sign-ups with the same email at once: the unique index catches the second.
    if ((err as { code?: string }).code === "P2002") {
      res.status(409).json({ error: "An account with that email already exists." });
      return;
    }
    throw err;
  }
});

authRouter.post("/login", authLimiter, async (req, res) => {
  const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  const user = email ? await prisma.user.findUnique({ where: { email } }) : null;
  const valid = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !valid) {
    res.status(401).json({ error: "Incorrect email or password." });
    return;
  }
  setSessionCookie(res, user.id);
  res.json({ user: toAuthUser(user) });
});

authRouter.post("/logout", (_req, res) => {
  clearSessionCookie(res);
  res.status(204).end();
});

/** The signed-in user, or `{ user: null }` for guests (not an error: guests are welcome). */
authRouter.get("/me", (req, res) => {
  res.json({ user: req.user ?? null });
});

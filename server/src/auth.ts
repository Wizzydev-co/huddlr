import bcrypt from "bcryptjs";
import { Router, type NextFunction, type Request, type Response } from "express";
import jwt from "jsonwebtoken";
import { IS_PRODUCTION, JWT_SECRET } from "./config.js";
import { prisma } from "./db.js";
import { rateLimit } from "./rateLimit.js";
import { displayName, LoginBody, parseBody, RegisterBody } from "./validation.js";

/** What the app knows about a signed-in user. Never includes the password hash. */
export interface AuthUser {
  id: string;
  name: string;
  email: string;
}

export const SESSION_COOKIE = "huddlr_session";
const SESSION_DAYS = 7;
const BCRYPT_ROUNDS = 12;
/** Socket tokens only need to live long enough to open the connection. */
const SOCKET_TOKEN_SECONDS = 120;

// A fixed hash to compare against when the email is unknown, so both cases take the same time.
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", BCRYPT_ROUNDS);

const toAuthUser = ({ id, name, email }: AuthUser): AuthUser => ({ id, name, email });

/** Cleans a display name; empty string when there's nothing usable. */
export function cleanName(value: unknown): string {
  const result = displayName.safeParse(value);
  return result.success ? result.data : "";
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

const findUser = (id: string) => prisma.user.findUnique({ where: { id }, select: { id: true, name: true, email: true } });

/** Verifies a JWT for the given purpose and returns its user id. */
function verify(token: string, audience: "session" | "socket"): string | null {
  try {
    const payload = jwt.verify(token, JWT_SECRET, { algorithms: ["HS256"], audience });
    return typeof payload === "object" && typeof payload.sub === "string" ? payload.sub : null;
  } catch {
    return null;
  }
}

/** Resolves the user behind a Cookie header, or null for guests and bad or expired sessions. */
export async function userFromCookieHeader(header: string | undefined): Promise<AuthUser | null> {
  const token = readCookie(header, SESSION_COOKIE);
  const userId = token ? verify(token, "session") : null;
  // Look the user up so a deleted account can't keep using an old token.
  return userId ? findUser(userId) : null;
}

/** Resolves the user behind a short-lived socket token (see GET /api/auth/socket-token). */
export async function userFromSocketToken(token: unknown): Promise<AuthUser | null> {
  if (typeof token !== "string" || token.length > 2048) return null;
  const userId = verify(token, "socket");
  return userId ? findUser(userId) : null;
}

function setSessionCookie(res: Response, userId: string) {
  const token = jwt.sign({}, JWT_SECRET, { subject: userId, audience: "session", expiresIn: `${SESSION_DAYS}d`, algorithm: "HS256" });
  res.cookie(SESSION_COOKIE, token, {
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
  const body = parseBody(RegisterBody, req.body, res);
  if (!body) return;
  const { name, email, password } = body;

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
  const body = parseBody(LoginBody, req.body, res);
  if (!body) return;
  const user = body.email ? await prisma.user.findUnique({ where: { email: body.email } }) : null;
  const valid = await bcrypt.compare(body.password, user?.passwordHash ?? DUMMY_HASH);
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

/**
 * A two-minute token the client passes when opening its socket. Lets the socket server
 * identify the user even when it's on a different site from the web client (where the
 * session cookie isn't sent). Guests get `{ token: null }`.
 */
authRouter.get("/socket-token", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!req.user) {
    res.json({ token: null });
    return;
  }
  const token = jwt.sign({}, JWT_SECRET, { subject: req.user.id, audience: "socket", expiresIn: SOCKET_TOKEN_SECONDS, algorithm: "HS256" });
  res.json({ token });
});

import type { Response } from "express";
import { z } from "zod";

export const MAX_NAME_LENGTH = 40;
export const MAX_MESSAGE_LENGTH = 1000;
const MIN_PASSWORD = 8;
/** bcrypt only uses the first 72 bytes, so refuse longer passwords rather than silently truncating. */
const MAX_PASSWORD_BYTES = 72;

/** Collapses whitespace and trims; empty means "not given". */
export const displayName = z
  .string()
  .transform((s) => s.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH));

const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, "Enter a valid email address.")
  .pipe(z.email("Enter a valid email address."));

// ---------- HTTP bodies ----------
export const RegisterBody = z.object({
  name: displayName.pipe(z.string().min(1, "Enter your name.")),
  email,
  password: z
    .string()
    .min(MIN_PASSWORD, `Use at least ${MIN_PASSWORD} characters.`)
    .refine((p) => Buffer.byteLength(p) <= MAX_PASSWORD_BYTES, "That password is too long."),
});

export const LoginBody = z.object({
  email: z.string().trim().toLowerCase().max(254).default(""),
  password: z.string().max(1024).default(""),
});

export const CreateMeetingBody = z.object({ waitingRoomEnabled: z.boolean().default(false) }).default({ waitingRoomEnabled: false });

export const MeetingCode = z
  .string()
  .toLowerCase()
  .regex(/^[a-z0-9-]{3,64}$/);

/** Parses a request body, or sends a 400 with per-field messages and returns null. */
export function parseBody<T extends z.ZodType>(schema: T, body: unknown, res: Response): z.output<T> | null {
  const result = schema.safeParse(body ?? {});
  if (result.success) return result.data;
  const fieldErrors: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const key = String(issue.path[0] ?? "body");
    fieldErrors[key] ??= issue.message;
  }
  res.status(400).json({ error: "Check the highlighted fields.", fieldErrors });
  return null;
}

// ---------- Socket payloads ----------
const socketId = z.string().min(1).max(64);
/** SDP is a few KB; cap it so nobody can make the server relay megabytes. */
const sdp = z.object({ type: z.enum(["offer", "answer", "pranswer", "rollback"]), sdp: z.string().max(32_000).optional() });
const candidate = z.object({
  candidate: z.string().max(1024).optional(),
  sdpMid: z.string().max(64).nullish(),
  sdpMLineIndex: z.number().int().min(0).max(64).nullish(),
  usernameFragment: z.string().max(256).nullish(),
});

export const JoinPayload = z.object({
  roomId: MeetingCode,
  name: displayName.catch(""),
  audioEnabled: z.boolean().catch(false),
  videoEnabled: z.boolean().catch(false),
});
export const StatePayload = z
  .object({ name: displayName, audioEnabled: z.boolean(), videoEnabled: z.boolean() })
  .partial();
export const SignalPayload = z.object({ to: socketId, sdp });
export const CandidatePayload = z.object({ to: socketId, candidate });
export const HandPayload = z.object({ raised: z.boolean() });
export const ChatPayload = z.object({ text: z.string().max(MAX_MESSAGE_LENGTH * 4) });
export const PeerPayload = z.object({ peerId: socketId });
export const LockPayload = z.object({ locked: z.boolean() });
export const WaitingRoomPayload = z.object({ enabled: z.boolean() });

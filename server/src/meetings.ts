import { randomInt } from "node:crypto";
import { Router } from "express";
import { requireUser } from "./auth.js";
import { IS_PRODUCTION } from "./config.js";
import { prisma } from "./db.js";
import { rateLimit } from "./rateLimit.js";
import { CreateMeetingBody, MeetingCode, parseBody } from "./validation.js";

// No vowels or look-alike letters, so codes don't spell words and are easy to read aloud.
const ALPHABET = "bcdfghjkmnpqrstvwxz";

/** A short meeting code like "kfp-twzq-mhd" (~6e12 combinations). */
function generateCode(): string {
  const chars = Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]);
  return `${chars.slice(0, 3).join("")}-${chars.slice(3, 7).join("")}-${chars.slice(7).join("")}`;
}

export const meetingsRouter = Router();

const createLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: IS_PRODUCTION ? 60 : 1000, message: "Too many meetings created. Try again later." });

/** Signed-in users create meetings and become their host. */
meetingsRouter.post("/", requireUser, createLimiter, async (req, res) => {
  const body = parseBody(CreateMeetingBody, req.body, res);
  if (!body) return;
  const { waitingRoomEnabled } = body;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const meeting = await prisma.meeting.create({
        data: { code: generateCode(), hostId: req.user!.id, waitingRoomEnabled },
      });
      res.status(201).json({ code: meeting.code });
      return;
    } catch (err) {
      if ((err as { code?: string }).code !== "P2002") throw err; // code taken: try another
    }
  }
  res.status(500).json({ error: "Couldn't create a meeting. Try again." });
});

/** Public details for the lobby: does it exist, has it ended, who hosts it. */
meetingsRouter.get("/:code", async (req, res) => {
  const parsed = MeetingCode.safeParse(req.params.code);
  const code = parsed.success ? parsed.data : "";
  const meeting = parsed.success
    ? await prisma.meeting.findUnique({ where: { code }, include: { host: { select: { name: true } } } })
    : null;
  if (!meeting) {
    res.status(404).json({ error: "Meeting not found." });
    return;
  }
  res.json({
    code: meeting.code,
    hostName: meeting.host.name,
    ended: meeting.endedAt !== null,
    isHost: req.user?.id === meeting.hostId,
  });
});

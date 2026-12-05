import { randomInt } from "node:crypto";
import { Router } from "express";
import { requireUser } from "./auth.js";
import { prisma } from "./db.js";

// No vowels or look-alike letters, so codes don't spell words and are easy to read aloud.
const ALPHABET = "bcdfghjkmnpqrstvwxz";
export const MEETING_CODE_PATTERN = /^[a-z0-9-]{3,64}$/;

/** A short meeting code like "kfp-twzq-mhd" (~6e12 combinations). */
function generateCode(): string {
  const chars = Array.from({ length: 10 }, () => ALPHABET[randomInt(ALPHABET.length)]);
  return `${chars.slice(0, 3).join("")}-${chars.slice(3, 7).join("")}-${chars.slice(7).join("")}`;
}

export const meetingsRouter = Router();

/** Signed-in users create meetings and become their host. */
meetingsRouter.post("/", requireUser, async (req, res) => {
  const waitingRoomEnabled = req.body?.waitingRoomEnabled === true;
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
  const code = req.params.code.toLowerCase();
  const meeting = MEETING_CODE_PATTERN.test(code)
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

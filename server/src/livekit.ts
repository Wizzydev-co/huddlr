import { AccessToken, RoomServiceClient } from "livekit-server-sdk";
import { LIVEKIT } from "./config.js";

/** What a participant needs to connect their audio and video to LiveKit. */
export interface MediaAccess {
  url: string;
  token: string;
}

/**
 * Tokens only need to last until the connection is made (LiveKit refreshes them while
 * connected). Keeping them short means a removed participant can't reuse one for long.
 */
const TOKEN_TTL = "10m";

const roomService = LIVEKIT ? new RoomServiceClient(LIVEKIT.url.replace(/^ws/, "http"), LIVEKIT.apiKey, LIVEKIT.apiSecret) : null;

/**
 * A LiveKit token for one meeting. The identity is the participant's socket id, so it matches
 * everything else the server tracks about them (host, presenter, raised hands).
 */
export async function mediaAccess(room: string, identity: string, name: string): Promise<MediaAccess | null> {
  if (!LIVEKIT) return null;
  const token = new AccessToken(LIVEKIT.apiKey, LIVEKIT.apiSecret, { identity, name, ttl: TOKEN_TTL });
  token.addGrant({
    room,
    roomJoin: true,
    canPublish: true,
    canSubscribe: true,
    // Chat, hands and host controls go through our own server, which checks permissions.
    canPublishData: false,
    canUpdateOwnMetadata: false,
  });
  return { url: LIVEKIT.url, token: await token.toJwt() };
}

/** Drops someone's audio and video connection (they left, were removed, or lost the meeting). */
export function removeFromMedia(room: string, identity: string): void {
  roomService?.removeParticipant(room, identity).catch((err: unknown) => {
    // Not connected to LiveKit (yet, or any more): nothing to do.
    if ((err as { status?: number }).status !== 404) console.warn(`[livekit] couldn't remove ${identity} from ${room}`, err);
  });
}

/** Disconnects everyone from a meeting's audio and video. */
export function endMedia(room: string): void {
  roomService?.deleteRoom(room).catch((err: unknown) => {
    if ((err as { status?: number }).status !== 404) console.warn(`[livekit] couldn't close room ${room}`, err);
  });
}

export function describeMedia(): string {
  return LIVEKIT ? `LiveKit at ${LIVEKIT.url}` : "no LiveKit (no audio or video)";
}

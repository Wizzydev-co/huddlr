// No vowels or look-alike letters, so codes don't spell words and are easy to read aloud.
const ALPHABET = "bcdfghjkmnpqrstvwxz";

/** A short room code like "kfp-twzq-mhd" (~7.6e10 combinations). */
export function generateRoomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  const chars = Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]);
  return `${chars.slice(0, 3).join("")}-${chars.slice(3, 7).join("")}-${chars.slice(7).join("")}`;
}

const ROOM_ID_PATTERN = /^[a-z0-9-]{3,64}$/i;

export function isValidRoomId(id: string): boolean {
  return ROOM_ID_PATTERN.test(id);
}

/** Accepts a bare code or a full invite link and returns the room ID, or null. */
export function parseRoomInput(input: string): string | null {
  const value = input.trim();
  if (!value) return null;
  const match = value.match(/\/room\/([^/?#]+)/);
  const id = (match ? decodeURIComponent(match[1]) : value).toLowerCase();
  return isValidRoomId(id) ? id : null;
}

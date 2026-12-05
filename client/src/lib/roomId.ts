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

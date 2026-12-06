/** API base URL; empty means the same origin as the app. */
export const API_URL = (import.meta.env.VITE_API_URL ?? "").replace(/\/+$/, "");
/** Socket.IO URL; undefined means the same origin as the app. */
export const SOCKET_URL = (import.meta.env.VITE_SOCKET_URL ?? API_URL).replace(/\/+$/, "") || undefined;

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly fieldErrors: Record<string, string> = {},
  ) {
    super(message);
  }
}

/** JSON request to the Huddlr server. Sends the session cookie; throws ApiError on failure. */
export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, {
      method: options.method ?? "GET",
      credentials: "include",
      headers: options.body === undefined ? undefined : { "Content-Type": "application/json" },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new ApiError("Can't reach the server. Check your connection and try again.", 0);
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error ?? `Request failed (${res.status}).`, res.status, data.fieldErrors);
  return data as T;
}

export interface User {
  id: string;
  name: string;
  email: string;
}

export interface MeetingDetails {
  code: string;
  hostName: string;
  ended: boolean;
  /** You created this meeting. */
  isHost: boolean;
}

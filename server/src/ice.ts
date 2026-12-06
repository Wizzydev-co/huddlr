import { createHmac } from "node:crypto";
import { ICE } from "./config.js";

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface IceConfig {
  iceServers: IceServer[];
  iceTransportPolicy: "all" | "relay";
}

let cloudflareCache: { servers: IceServer[]; expiresAt: number } | null = null;

/** Short-lived TURN credentials from Cloudflare Realtime TURN. Cached for half their lifetime. */
async function cloudflareServers(): Promise<IceServer[]> {
  if (cloudflareCache && cloudflareCache.expiresAt > Date.now()) return cloudflareCache.servers;
  const res = await fetch(`https://rtc.live.cloudflare.com/v1/turn/keys/${ICE.cloudflareKeyId}/credentials/generate-ice-servers`, {
    method: "POST",
    headers: { Authorization: `Bearer ${ICE.cloudflareToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ttl: ICE.turnTtl }),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`Cloudflare TURN credentials request failed (${res.status})`);
  const data = (await res.json()) as { iceServers: IceServer | IceServer[] };
  const list = Array.isArray(data.iceServers) ? data.iceServers : [data.iceServers];
  // Browsers time out on port 53, so drop those URLs.
  const servers = list.map((s) => ({
    ...s,
    urls: (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => !/:53(\?|$)/.test(u)),
  }));
  cloudflareCache = { servers, expiresAt: Date.now() + (ICE.turnTtl * 1000) / 2 };
  return servers;
}

/** coturn's "TURN REST API": username = expiry:label, password = HMAC-SHA1(secret, username). */
function coturnCredentials(label: string): { username: string; credential: string } {
  const expiry = Math.floor(Date.now() / 1000) + ICE.turnTtl;
  const username = `${expiry}:${label}`;
  const credential = createHmac("sha1", ICE.turnSecret!).update(username).digest("base64");
  return { username, credential };
}

/**
 * ICE servers for one participant. Sent when they're let into a meeting, so only people
 * in a meeting ever see TURN credentials.
 */
export async function iceConfigFor(label: string): Promise<IceConfig> {
  const iceServers: IceServer[] = [];
  if (ICE.stunUrls.length) iceServers.push({ urls: ICE.stunUrls });

  if (ICE.cloudflareKeyId && ICE.cloudflareToken) {
    try {
      iceServers.push(...(await cloudflareServers()));
    } catch (err) {
      console.error("[ice] couldn't get Cloudflare TURN credentials", err);
    }
  }
  if (ICE.turnUrls.length) {
    if (ICE.turnSecret) iceServers.push({ urls: ICE.turnUrls, ...coturnCredentials(label) });
    else iceServers.push({ urls: ICE.turnUrls, username: ICE.turnUsername, credential: ICE.turnCredential });
  }
  return { iceServers, iceTransportPolicy: ICE.transportPolicy };
}

export function describeIce(): string {
  const turn = ICE.cloudflareKeyId ? "Cloudflare TURN" : ICE.turnUrls.length ? (ICE.turnSecret ? "TURN (coturn secret)" : "TURN (static)") : "no TURN";
  return `${ICE.stunUrls.length} STUN, ${turn}, policy ${ICE.transportPolicy}`;
}

import { io, type Socket } from "socket.io-client";
import { api, SOCKET_URL } from "./api";
import type { ClientToServerEvents, ServerToClientEvents } from "./signaling";

/**
 * Before each (re)connect, fetch a short-lived token that tells the server who we are.
 * That works even when the socket server is on another site, where cookies aren't sent.
 */
async function socketAuth(callback: (data: { token?: string }) => void) {
  try {
    const { token } = await api<{ token: string | null }>("/api/auth/socket-token");
    callback(token ? { token } : {});
  } catch {
    callback({}); // connect as a guest rather than not at all
  }
}

export const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io(SOCKET_URL, {
  autoConnect: false,
  withCredentials: true,
  auth: socketAuth,
  // Keep trying for as long as the page is open; back off to every 5 s.
  reconnectionDelay: 500,
  reconnectionDelayMax: 5000,
});

socket.on("connect", () => {
  console.log("connected", socket.id);
});

socket.on("disconnect", (reason) => {
  console.log("disconnected", reason);
});

socket.on("connect_error", (err) => {
  console.error("socket connect_error", err.message);
});

// Handy for debugging in the console, and used by the end-to-end test to simulate a dropped connection.
(window as unknown as { __socket: typeof socket }).__socket = socket;

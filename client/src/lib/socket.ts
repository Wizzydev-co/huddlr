import { io, type Socket } from "socket.io-client";
import { SERVER_URL } from "./api";
import type { ClientToServerEvents, ServerToClientEvents } from "./signaling";

export const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io(SERVER_URL, {
  autoConnect: false,
  // Send the session cookie so the server knows who we are (guests have none).
  withCredentials: true,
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

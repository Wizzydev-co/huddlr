import type { Server, Socket } from "socket.io";

/** Minimal shapes of the WebRTC payloads the server relays (it never inspects them). */
export interface SessionDescription {
  type: "offer" | "answer" | "pranswer" | "rollback";
  sdp?: string;
}

export interface IceCandidate {
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
  usernameFragment?: string | null;
}

/** What other participants know about you. */
export interface PeerState {
  name: string;
  audioEnabled: boolean;
  videoEnabled: boolean;
}

export interface PeerInfo extends PeerState {
  id: string;
}

export type JoinResult =
  | { ok: true; peers: PeerInfo[] }
  | { ok: false; error: "room-full" | "invalid-room" };

export interface ClientToServerEvents {
  "join-room": (payload: { roomId: string } & PeerState, ack: (result: JoinResult) => void) => void;
  "leave-room": () => void;
  "update-state": (payload: Partial<PeerState>) => void;
  offer: (payload: { to: string; sdp: SessionDescription }) => void;
  answer: (payload: { to: string; sdp: SessionDescription }) => void;
  "ice-candidate": (payload: { to: string; candidate: IceCandidate }) => void;
}

export interface ServerToClientEvents {
  "user-joined": (payload: PeerInfo) => void;
  "peer-updated": (payload: { id: string } & Partial<PeerState>) => void;
  "user-left": (payload: { socketId: string }) => void;
  offer: (payload: { from: string; sdp: SessionDescription }) => void;
  answer: (payload: { from: string; sdp: SessionDescription }) => void;
  "ice-candidate": (payload: { from: string; candidate: IceCandidate }) => void;
}

interface SocketData {
  state?: PeerState;
}

/** 1-to-1 calls for now. Raise this when the client moves to a mesh or SFU. */
export const MAX_PEERS_PER_ROOM = 2;

const ROOM_ID_PATTERN = /^[a-z0-9-]{3,64}$/i;
const MAX_NAME_LENGTH = 40;

type AppServer = Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;
type AppSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

function cleanName(value: unknown): string {
  const name = typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, MAX_NAME_LENGTH) : "";
  return name || "Guest";
}

/** Keep only well-typed fields from a client-sent partial state. */
function cleanPartialState(input: unknown): Partial<PeerState> {
  if (!input || typeof input !== "object") return {};
  const raw = input as Record<string, unknown>;
  const out: Partial<PeerState> = {};
  if ("name" in raw) out.name = cleanName(raw.name);
  if (typeof raw.audioEnabled === "boolean") out.audioEnabled = raw.audioEnabled;
  if (typeof raw.videoEnabled === "boolean") out.videoEnabled = raw.videoEnabled;
  return out;
}

export function registerSignaling(io: AppServer) {
  io.on("connection", (socket: AppSocket) => {
    console.log(`[socket] connected ${socket.id}`);
    let currentRoom: string | null = null;

    const membersOf = (roomId: string) => io.sockets.adapter.rooms.get(roomId) ?? new Set<string>();
    const isRoommate = (id: string) => currentRoom !== null && id !== socket.id && membersOf(currentRoom).has(id);
    const infoOf = (id: string): PeerInfo => {
      const state = io.sockets.sockets.get(id)?.data.state;
      return { id, name: state?.name ?? "Guest", audioEnabled: state?.audioEnabled ?? false, videoEnabled: state?.videoEnabled ?? false };
    };

    const leaveCurrentRoom = () => {
      if (!currentRoom) return;
      const roomId = currentRoom;
      currentRoom = null;
      socket.to(roomId).emit("user-left", { socketId: socket.id });
      void socket.leave(roomId);
      console.log(`[room ${roomId}] ${socket.id} left`);
    };

    socket.on("join-room", (payload, ack) => {
      if (typeof ack !== "function") return;
      const roomId = payload?.roomId;
      if (typeof roomId !== "string" || !ROOM_ID_PATTERN.test(roomId)) {
        ack({ ok: false, error: "invalid-room" });
        return;
      }
      if (currentRoom && currentRoom !== roomId) leaveCurrentRoom();

      const peerIds = [...membersOf(roomId)].filter((id) => id !== socket.id);
      if (currentRoom !== roomId && peerIds.length >= MAX_PEERS_PER_ROOM) {
        ack({ ok: false, error: "room-full" });
        return;
      }

      socket.data.state = {
        name: cleanName(payload.name),
        audioEnabled: payload.audioEnabled === true,
        videoEnabled: payload.videoEnabled === true,
      };
      const alreadyIn = currentRoom === roomId;
      void socket.join(roomId);
      currentRoom = roomId;
      if (!alreadyIn) socket.to(roomId).emit("user-joined", infoOf(socket.id));
      console.log(`[room ${roomId}] ${socket.id} joined as "${socket.data.state.name}" (${peerIds.length + 1} in room)`);
      ack({ ok: true, peers: peerIds.map(infoOf) });
    });

    socket.on("update-state", (payload) => {
      if (!currentRoom || !socket.data.state) return;
      const changes = cleanPartialState(payload);
      if (!Object.keys(changes).length) return;
      socket.data.state = { ...socket.data.state, ...changes };
      socket.to(currentRoom).emit("peer-updated", { id: socket.id, ...changes });
    });

    // Relay messages only between sockets in the same room.
    socket.on("offer", ({ to, sdp }) => {
      if (isRoommate(to)) io.to(to).emit("offer", { from: socket.id, sdp });
    });
    socket.on("answer", ({ to, sdp }) => {
      if (isRoommate(to)) io.to(to).emit("answer", { from: socket.id, sdp });
    });
    socket.on("ice-candidate", ({ to, candidate }) => {
      if (isRoommate(to)) io.to(to).emit("ice-candidate", { from: socket.id, candidate });
    });

    socket.on("leave-room", leaveCurrentRoom);
    socket.on("disconnecting", leaveCurrentRoom);
    socket.on("disconnect", (reason) => {
      console.log(`[socket] disconnected ${socket.id} (${reason})`);
    });
  });
}

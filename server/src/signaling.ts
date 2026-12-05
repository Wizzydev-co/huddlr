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

/** What a client tells the others about itself. */
export interface PeerState {
  name: string;
  audioEnabled: boolean;
  videoEnabled: boolean;
}

export interface PeerInfo extends PeerState {
  id: string;
  /** Server time the hand went up, for ordering; null when lowered. */
  handRaisedAt: number | null;
}

export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  sentAt: number;
}

export type JoinResult =
  | { ok: true; peers: PeerInfo[]; sharerId: string | null }
  | { ok: false; error: "room-full" | "invalid-room" };

export type ShareResult = { ok: true } | { ok: false; sharerId: string; sharerName: string };
export type ChatResult = { ok: true } | { ok: false; error: "empty" | "too-long" | "rate-limited" };

export interface ClientToServerEvents {
  "join-room": (payload: { roomId: string } & PeerState, ack: (result: JoinResult) => void) => void;
  "leave-room": () => void;
  "update-state": (payload: Partial<PeerState>) => void;
  offer: (payload: { to: string; sdp: SessionDescription }) => void;
  answer: (payload: { to: string; sdp: SessionDescription }) => void;
  "ice-candidate": (payload: { to: string; candidate: IceCandidate }) => void;
  "start-share": (ack: (result: ShareResult) => void) => void;
  "stop-share": () => void;
  "set-hand": (payload: { raised: boolean }, ack: (handRaisedAt: number | null) => void) => void;
  "chat-send": (payload: { text: string }, ack: (result: ChatResult) => void) => void;
  "chat-history": (ack: (messages: ChatMessage[]) => void) => void;
}

export interface ServerToClientEvents {
  "user-joined": (payload: PeerInfo) => void;
  "peer-updated": (payload: { id: string } & Partial<Omit<PeerInfo, "id">>) => void;
  "user-left": (payload: { socketId: string }) => void;
  offer: (payload: { from: string; sdp: SessionDescription }) => void;
  answer: (payload: { from: string; sdp: SessionDescription }) => void;
  "ice-candidate": (payload: { from: string; candidate: IceCandidate }) => void;
  "share-changed": (payload: { sharerId: string | null }) => void;
  "chat-message": (message: ChatMessage) => void;
}

interface SocketData {
  state?: PeerState;
  handRaisedAt?: number | null;
}

interface RoomState {
  sharerId: string | null;
  messages: ChatMessage[];
}

/** 1-to-1 calls for now. Raise this when the client moves to a mesh or SFU. */
export const MAX_PEERS_PER_ROOM = 2;

const ROOM_ID_PATTERN = /^[a-z0-9-]{3,64}$/i;
const MAX_NAME_LENGTH = 40;
const MAX_MESSAGE_LENGTH = 1000;
const CHAT_HISTORY = 200;
/** At most this many chat messages per socket in any rolling window. */
const CHAT_BURST = { count: 10, windowMs: 10_000 };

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

let messageCounter = 0;

export function registerSignaling(io: AppServer) {
  const rooms = new Map<string, RoomState>();
  const roomState = (roomId: string) => {
    let state = rooms.get(roomId);
    if (!state) {
      state = { sharerId: null, messages: [] };
      rooms.set(roomId, state);
    }
    return state;
  };

  io.on("connection", (socket: AppSocket) => {
    console.log(`[socket] connected ${socket.id}`);
    let currentRoom: string | null = null;
    let recentMessages: number[] = [];

    const membersOf = (roomId: string) => io.sockets.adapter.rooms.get(roomId) ?? new Set<string>();
    const isRoommate = (id: string) => currentRoom !== null && id !== socket.id && membersOf(currentRoom).has(id);
    const infoOf = (id: string): PeerInfo => {
      const data = io.sockets.sockets.get(id)?.data;
      return {
        id,
        name: data?.state?.name ?? "Guest",
        audioEnabled: data?.state?.audioEnabled ?? false,
        videoEnabled: data?.state?.videoEnabled ?? false,
        handRaisedAt: data?.handRaisedAt ?? null,
      };
    };

    const stopSharing = (roomId: string) => {
      const room = rooms.get(roomId);
      if (room?.sharerId !== socket.id) return;
      room.sharerId = null;
      io.to(roomId).emit("share-changed", { sharerId: null });
      console.log(`[room ${roomId}] ${socket.id} stopped sharing`);
    };

    const leaveCurrentRoom = () => {
      if (!currentRoom) return;
      const roomId = currentRoom;
      currentRoom = null;
      stopSharing(roomId);
      socket.data.handRaisedAt = null;
      socket.to(roomId).emit("user-left", { socketId: socket.id });
      void socket.leave(roomId);
      // Forget the room (and its chat) once everyone has gone.
      if ([...membersOf(roomId)].every((id) => id === socket.id)) rooms.delete(roomId);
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
      if (!alreadyIn) socket.data.handRaisedAt = null;
      void socket.join(roomId);
      currentRoom = roomId;
      if (!alreadyIn) socket.to(roomId).emit("user-joined", infoOf(socket.id));
      console.log(`[room ${roomId}] ${socket.id} joined as "${socket.data.state.name}" (${peerIds.length + 1} in room)`);
      ack({ ok: true, peers: peerIds.map(infoOf), sharerId: roomState(roomId).sharerId });
    });

    socket.on("update-state", (payload) => {
      if (!currentRoom || !socket.data.state) return;
      const changes = cleanPartialState(payload);
      if (!Object.keys(changes).length) return;
      socket.data.state = { ...socket.data.state, ...changes };
      socket.to(currentRoom).emit("peer-updated", { id: socket.id, ...changes });
    });

    // ---------- WebRTC signaling (only between sockets in the same room) ----------
    socket.on("offer", ({ to, sdp }) => {
      if (isRoommate(to)) io.to(to).emit("offer", { from: socket.id, sdp });
    });
    socket.on("answer", ({ to, sdp }) => {
      if (isRoommate(to)) io.to(to).emit("answer", { from: socket.id, sdp });
    });
    socket.on("ice-candidate", ({ to, candidate }) => {
      if (isRoommate(to)) io.to(to).emit("ice-candidate", { from: socket.id, candidate });
    });

    // ---------- Screen sharing: one sharer per room ----------
    socket.on("start-share", (ack) => {
      if (typeof ack !== "function" || !currentRoom) return;
      const room = roomState(currentRoom);
      if (room.sharerId && room.sharerId !== socket.id && membersOf(currentRoom).has(room.sharerId)) {
        ack({ ok: false, sharerId: room.sharerId, sharerName: infoOf(room.sharerId).name });
        return;
      }
      room.sharerId = socket.id;
      io.to(currentRoom).emit("share-changed", { sharerId: socket.id });
      console.log(`[room ${currentRoom}] ${socket.id} started sharing`);
      ack({ ok: true });
    });

    socket.on("stop-share", () => {
      if (currentRoom) stopSharing(currentRoom);
    });

    // ---------- Raise hand ----------
    socket.on("set-hand", (payload, ack) => {
      if (!currentRoom) return;
      const raised = payload?.raised === true;
      // Keep the original time if it was already up, so the queue order is stable.
      const handRaisedAt = raised ? (socket.data.handRaisedAt ?? Date.now()) : null;
      socket.data.handRaisedAt = handRaisedAt;
      socket.to(currentRoom).emit("peer-updated", { id: socket.id, handRaisedAt });
      if (typeof ack === "function") ack(handRaisedAt);
    });

    // ---------- Chat ----------
    socket.on("chat-send", (payload, ack) => {
      if (typeof ack !== "function" || !currentRoom) return;
      const text = typeof payload?.text === "string" ? payload.text.trim() : "";
      if (!text) return ack({ ok: false, error: "empty" });
      if (text.length > MAX_MESSAGE_LENGTH) return ack({ ok: false, error: "too-long" });

      const now = Date.now();
      recentMessages = recentMessages.filter((t) => now - t < CHAT_BURST.windowMs);
      if (recentMessages.length >= CHAT_BURST.count) return ack({ ok: false, error: "rate-limited" });
      recentMessages.push(now);

      const message: ChatMessage = {
        id: `${now.toString(36)}-${(++messageCounter).toString(36)}`,
        senderId: socket.id,
        senderName: socket.data.state?.name ?? "Guest",
        text,
        sentAt: now,
      };
      const room = roomState(currentRoom);
      room.messages.push(message);
      if (room.messages.length > CHAT_HISTORY) room.messages.splice(0, room.messages.length - CHAT_HISTORY);
      io.to(currentRoom).emit("chat-message", message);
      ack({ ok: true });
    });

    socket.on("chat-history", (ack) => {
      if (typeof ack !== "function") return;
      ack(currentRoom ? [...roomState(currentRoom).messages] : []);
    });

    socket.on("leave-room", leaveCurrentRoom);
    socket.on("disconnecting", leaveCurrentRoom);
    socket.on("disconnect", (reason) => {
      console.log(`[socket] disconnected ${socket.id} (${reason})`);
    });
  });
}

import type { Server, Socket } from "socket.io";
import { userFromCookieHeader, userFromSocketToken, type AuthUser } from "./auth.js";
import { prisma } from "./db.js";
import { iceConfigFor, type IceConfig } from "./ice.js";
import {
  CandidatePayload,
  ChatPayload,
  HandPayload,
  JoinPayload,
  LockPayload,
  MAX_MESSAGE_LENGTH,
  PeerPayload,
  SignalPayload,
  StatePayload,
  WaitingRoomPayload,
} from "./validation.js";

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
  /** Signed in with an account (otherwise a guest). */
  signedIn: boolean;
}

export interface RoomSettings {
  locked: boolean;
  waitingRoomEnabled: boolean;
}

/** Someone in the waiting room, as the host sees them. */
export interface WaitingPerson {
  id: string;
  name: string;
  signedIn: boolean;
  /** Server time they started waiting. */
  since: number;
}

export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  sentAt: number;
}

export type JoinError = "room-full" | "invalid-room" | "not-found" | "ended" | "locked" | "removed";

export interface IceServer {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export type JoinResult =
  | {
      status: "joined";
      peers: PeerInfo[];
      sharerId: string | null;
      hostId: string | null;
      settings: RoomSettings;
      /** STUN/TURN servers (with short-lived credentials) for this participant's connections. */
      ice: { iceServers: IceServer[]; iceTransportPolicy: "all" | "relay" };
    }
  /** The waiting room is on: wait for "admitted" (then join again) or "denied". */
  | { status: "waiting" }
  | { status: "rejected"; error: JoinError };

export type ShareResult = { ok: true } | { ok: false; sharerId: string; sharerName: string };
export type ChatResult = { ok: true } | { ok: false; error: "empty" | "too-long" | "rate-limited" | "failed" };
export type HostError = "not-in-room" | "not-host" | "invalid-target" | "failed";
export type HostResult = { ok: true } | { ok: false; error: HostError };
type HostAck = (result: HostResult) => void;

export interface ClientToServerEvents {
  "join-room": (payload: { roomId: string } & PeerState, ack: (result: JoinResult) => void) => void;
  /** Leave the meeting, or stop waiting to be let in. */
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
  // Host only. The server checks the sender is the current host.
  "host:mute": (payload: { peerId: string }, ack: HostAck) => void;
  "host:remove": (payload: { peerId: string }, ack: HostAck) => void;
  "host:admit": (payload: { peerId: string }, ack: HostAck) => void;
  "host:deny": (payload: { peerId: string }, ack: HostAck) => void;
  "host:set-locked": (payload: { locked: boolean }, ack: HostAck) => void;
  "host:set-waiting-room": (payload: { enabled: boolean }, ack: HostAck) => void;
  "host:end-meeting": (payload: Record<string, never>, ack: HostAck) => void;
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
  "host-changed": (payload: { hostId: string | null }) => void;
  "settings-changed": (settings: RoomSettings) => void;
  /** Sent to the host whenever the waiting room changes. */
  "waiting-list": (payload: { waiting: WaitingPerson[] }) => void;
  /** You're let in: send join-room again. */
  admitted: () => void;
  denied: () => void;
  "muted-by-host": () => void;
  removed: () => void;
  "meeting-ended": () => void;
}

interface SocketData {
  user: AuthUser | null;
  state?: PeerState;
  handRaisedAt?: number | null;
  /** Meeting code this socket is in, if any. */
  roomCode?: string | null;
  /** Meeting code this socket is waiting to be let into, if any. */
  waitingIn?: string | null;
}

interface Room {
  code: string;
  meetingId: string;
  /** Account that created the meeting. They take the host role whenever they're present. */
  ownerId: string;
  /** Socket id of the current host, or null when nobody is hosting. */
  hostId: string | null;
  settings: RoomSettings;
  sharerId: string | null;
  /** Socket ids in join order (host passes to the first one). */
  members: string[];
  waiting: Map<string, WaitingPerson>;
  /** Let in by the host; their next join-room skips the waiting room and the lock. */
  admitted: Set<string>;
  /** Removed by the host. Accounts stay out until the meeting is unloaded; guests only for that connection. */
  removedUsers: Set<string>;
  removedSockets: Set<string>;
  /** Set once the host ends the meeting. */
  ended: boolean;
}

/** 1-to-1 calls for now. Raise this when the client moves to a mesh or SFU. */
export const MAX_PEERS_PER_ROOM = 2;

const CHAT_HISTORY = 200;
/** At most this many chat messages per socket in any rolling window. */
const CHAT_BURST = { count: 10, windowMs: 10_000 };

type AppServer = Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;
type AppSocket = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>;

const noop = () => {};

export function registerSignaling(io: AppServer) {
  /** Meetings with someone in them or waiting. Settings live in the database; the rest is per session. */
  const rooms = new Map<string, Room>();
  const loading = new Map<string, Promise<Room | "not-found" | "ended">>();

  const loadRoom = (code: string): Promise<Room | "not-found" | "ended"> => {
    const existing = rooms.get(code);
    if (existing) return Promise.resolve(existing);
    let pending = loading.get(code);
    if (!pending) {
      pending = (async () => {
        const meeting = await prisma.meeting.findUnique({ where: { code } });
        if (!meeting) return "not-found" as const;
        if (meeting.endedAt) return "ended" as const;
        const room: Room = {
          code,
          meetingId: meeting.id,
          ownerId: meeting.hostId,
          hostId: null,
          settings: { locked: meeting.locked, waitingRoomEnabled: meeting.waitingRoomEnabled },
          sharerId: null,
          members: [],
          waiting: new Map(),
          admitted: new Set(),
          removedUsers: new Set(),
          removedSockets: new Set(),
          ended: false,
        };
        rooms.set(code, room);
        return room;
      })().finally(() => loading.delete(code));
      loading.set(code, pending);
    }
    return pending;
  };

  /** Forget a meeting's session state once nobody is in it or waiting. */
  const unloadIfEmpty = (room: Room) => {
    if (!room.members.length && !room.waiting.size && rooms.get(room.code) === room) rooms.delete(room.code);
  };

  const socketOf = (id: string) => io.sockets.sockets.get(id) as AppSocket | undefined;

  const infoOf = (id: string): PeerInfo => {
    const data = socketOf(id)?.data;
    return {
      id,
      name: data?.state?.name ?? "Guest",
      audioEnabled: data?.state?.audioEnabled ?? false,
      videoEnabled: data?.state?.videoEnabled ?? false,
      handRaisedAt: data?.handRaisedAt ?? null,
      signedIn: !!data?.user,
    };
  };

  const sendWaitingList = (room: Room) => {
    if (room.hostId) io.to(room.hostId).emit("waiting-list", { waiting: [...room.waiting.values()] });
  };

  const setHost = (room: Room, hostId: string | null) => {
    if (room.hostId === hostId) return;
    room.hostId = hostId;
    io.to(room.code).emit("host-changed", { hostId });
    if (hostId) sendWaitingList(room);
    console.log(`[room ${room.code}] host is now ${hostId ?? "nobody"}`);
  };

  const stopSharing = (room: Room, socketId: string) => {
    if (room.sharerId !== socketId) return;
    room.sharerId = null;
    io.to(room.code).emit("share-changed", { sharerId: null });
    console.log(`[room ${room.code}] ${socketId} stopped sharing`);
  };

  /** Takes a socket out of its meeting or waiting room, handing the host role on if needed. */
  const leaveRoom = (socket: AppSocket) => {
    const waitingCode = socket.data.waitingIn;
    if (waitingCode) {
      socket.data.waitingIn = null;
      const room = rooms.get(waitingCode);
      if (room) {
        room.admitted.delete(socket.id);
        if (room.waiting.delete(socket.id)) sendWaitingList(room);
        unloadIfEmpty(room);
      }
    }

    const code = socket.data.roomCode;
    if (!code) return;
    socket.data.roomCode = null;
    socket.data.handRaisedAt = null;
    void socket.leave(code);
    const room = rooms.get(code);
    if (!room) return;
    room.members = room.members.filter((id) => id !== socket.id);
    stopSharing(room, socket.id);
    io.to(code).emit("user-left", { socketId: socket.id });
    // The host left: the longest-standing participant takes over.
    if (room.hostId === socket.id) setHost(room, room.members[0] ?? null);
    console.log(`[room ${code}] ${socket.id} left (${room.members.length} in room)`);
    unloadIfEmpty(room);
  };

  // Identify the user from the session cookie. Anyone without one is a guest.
  io.use(async (socket, next) => {
    try {
      // A short-lived token from GET /api/auth/socket-token (works across sites), else the session cookie.
      const token = (socket.handshake.auth as { token?: unknown } | undefined)?.token;
      socket.data.user = (token ? await userFromSocketToken(token) : null) ?? (await userFromCookieHeader(socket.handshake.headers.cookie));
      next();
    } catch (err) {
      next(err as Error);
    }
  });

  io.on("connection", (socket: AppSocket) => {
    const who = socket.data.user ? `user ${socket.data.user.id}` : "guest";
    console.log(`[socket] connected ${socket.id} (${who})`);
    let recentMessages: number[] = [];

    const currentRoom = () => (socket.data.roomCode ? rooms.get(socket.data.roomCode) : undefined);
    const isRoommate = (id: string) => {
      const room = currentRoom();
      return !!room && id !== socket.id && room.members.includes(id);
    };

    socket.on("join-room", async (payload, ack) => {
      if (typeof ack !== "function") return;
      const reject = (error: JoinError) => ack({ status: "rejected", error });
      const parsed = JoinPayload.safeParse(payload);
      if (!parsed.success) return reject("invalid-room");
      const code = parsed.data.roomId;

      const user = socket.data.user;
      const state: PeerState = {
        name: parsed.data.name || user?.name || "Guest",
        audioEnabled: parsed.data.audioEnabled,
        videoEnabled: parsed.data.videoEnabled,
      };
      const iceFor = () => iceConfigFor(user?.id ?? socket.id);

      // Already in this meeting: just refresh our state.
      if (socket.data.roomCode === code) {
        const room = currentRoom()!;
        socket.data.state = state;
        return ack({
          status: "joined",
          peers: room.members.filter((id) => id !== socket.id).map(infoOf),
          sharerId: room.sharerId,
          hostId: room.hostId,
          settings: room.settings,
          ice: await iceFor(),
        });
      }
      if (socket.data.roomCode) leaveRoom(socket);

      let loaded: Awaited<ReturnType<typeof loadRoom>>;
      let ice: IceConfig;
      try {
        // Everything async happens here, so the checks below run without interruption.
        [loaded, ice] = await Promise.all([loadRoom(code), iceFor()]);
      } catch (err) {
        console.error(`[room ${code}] failed to load`, err);
        return reject("not-found");
      }
      if (!socket.connected) return;
      if (loaded === "not-found" || loaded === "ended") return reject(loaded);
      // The meeting may have been unloaded (everyone left) or ended while we waited for the database.
      const room = rooms.get(code) ?? loaded;
      if (room.ended) return reject("ended");
      rooms.set(code, room);

      // Waiting somewhere else? Stop.
      if (socket.data.waitingIn && socket.data.waitingIn !== code) leaveRoom(socket);

      const isOwner = !!user && user.id === room.ownerId;
      const admitted = room.admitted.has(socket.id);
      const stopWaiting = () => {
        room.admitted.delete(socket.id);
        if (room.waiting.delete(socket.id)) sendWaitingList(room);
        socket.data.waitingIn = null;
      };

      if (room.removedSockets.has(socket.id) || (user && room.removedUsers.has(user.id))) {
        stopWaiting();
        unloadIfEmpty(room);
        return reject("removed");
      }
      if (!isOwner && !admitted && room.settings.locked) {
        stopWaiting();
        unloadIfEmpty(room);
        return reject("locked");
      }
      if (!isOwner && !admitted && room.settings.waitingRoomEnabled) {
        socket.data.state = state;
        socket.data.waitingIn = code;
        if (!room.waiting.has(socket.id)) {
          room.waiting.set(socket.id, { id: socket.id, name: state.name, signedIn: !!user, since: Date.now() });
          sendWaitingList(room);
          console.log(`[room ${code}] ${socket.id} is waiting to be let in`);
        }
        return ack({ status: "waiting" });
      }

      // Checked after the waiting room, so people can wait while the host makes space.
      if (room.members.length >= MAX_PEERS_PER_ROOM) {
        stopWaiting();
        unloadIfEmpty(room);
        return reject("room-full");
      }
      stopWaiting();
      socket.data.state = state;
      socket.data.handRaisedAt = null;
      socket.data.roomCode = code;
      const peers = room.members.map(infoOf);
      room.members.push(socket.id);
      void socket.join(code);
      socket.to(code).emit("user-joined", infoOf(socket.id));
      // The meeting's owner always gets the host role back when they arrive.
      if (isOwner) setHost(room, socket.id);
      console.log(`[room ${code}] ${socket.id} joined as "${state.name}" (${room.members.length} in room)`);
      ack({ status: "joined", peers, sharerId: room.sharerId, hostId: room.hostId, settings: room.settings, ice });
      if (room.hostId === socket.id) sendWaitingList(room);
    });

    socket.on("update-state", (payload) => {
      const room = currentRoom();
      if (!room || !socket.data.state) return;
      const parsed = StatePayload.safeParse(payload);
      if (!parsed.success) return;
      const changes: Partial<PeerState> = { ...parsed.data };
      if (!changes.name) delete changes.name;
      if (!Object.keys(changes).length) return;
      socket.data.state = { ...socket.data.state, ...changes };
      socket.to(room.code).emit("peer-updated", { id: socket.id, ...changes });
    });

    // ---------- WebRTC signaling (only between sockets in the same meeting) ----------
    socket.on("offer", (payload) => {
      const parsed = SignalPayload.safeParse(payload);
      if (parsed.success && isRoommate(parsed.data.to)) io.to(parsed.data.to).emit("offer", { from: socket.id, sdp: parsed.data.sdp });
    });
    socket.on("answer", (payload) => {
      const parsed = SignalPayload.safeParse(payload);
      if (parsed.success && isRoommate(parsed.data.to)) io.to(parsed.data.to).emit("answer", { from: socket.id, sdp: parsed.data.sdp });
    });
    socket.on("ice-candidate", (payload) => {
      const parsed = CandidatePayload.safeParse(payload);
      if (parsed.success && isRoommate(parsed.data.to)) {
        io.to(parsed.data.to).emit("ice-candidate", { from: socket.id, candidate: parsed.data.candidate });
      }
    });

    // ---------- Screen sharing: one sharer per meeting ----------
    socket.on("start-share", (ack) => {
      const room = currentRoom();
      if (typeof ack !== "function" || !room) return;
      if (room.sharerId && room.sharerId !== socket.id && room.members.includes(room.sharerId)) {
        ack({ ok: false, sharerId: room.sharerId, sharerName: infoOf(room.sharerId).name });
        return;
      }
      room.sharerId = socket.id;
      io.to(room.code).emit("share-changed", { sharerId: socket.id });
      console.log(`[room ${room.code}] ${socket.id} started sharing`);
      ack({ ok: true });
    });

    socket.on("stop-share", () => {
      const room = currentRoom();
      if (room) stopSharing(room, socket.id);
    });

    // ---------- Raise hand ----------
    socket.on("set-hand", (payload, ack) => {
      const room = currentRoom();
      if (!room) return;
      const raised = HandPayload.safeParse(payload).data?.raised === true;
      // Keep the original time if it was already up, so the queue order is stable.
      const handRaisedAt = raised ? (socket.data.handRaisedAt ?? Date.now()) : null;
      socket.data.handRaisedAt = handRaisedAt;
      socket.to(room.code).emit("peer-updated", { id: socket.id, handRaisedAt });
      if (typeof ack === "function") ack(handRaisedAt);
    });

    // ---------- Chat (stored in the database) ----------
    socket.on("chat-send", async (payload, ack) => {
      const room = currentRoom();
      if (typeof ack !== "function" || !room) return;
      const text = ChatPayload.safeParse(payload).data?.text.trim() ?? "";
      if (!text) return ack({ ok: false, error: "empty" });
      if (text.length > MAX_MESSAGE_LENGTH) return ack({ ok: false, error: "too-long" });

      const now = Date.now();
      recentMessages = recentMessages.filter((t) => now - t < CHAT_BURST.windowMs);
      if (recentMessages.length >= CHAT_BURST.count) return ack({ ok: false, error: "rate-limited" });
      recentMessages.push(now);

      try {
        const saved = await prisma.chatMessage.create({
          data: { meetingId: room.meetingId, senderId: socket.id, senderName: socket.data.state?.name ?? "Guest", text },
        });
        const message: ChatMessage = {
          id: saved.id,
          senderId: saved.senderId,
          senderName: saved.senderName,
          text: saved.text,
          sentAt: saved.createdAt.getTime(),
        };
        // The sender may have left while the write was in flight.
        if (rooms.get(room.code) === room) io.to(room.code).emit("chat-message", message);
        ack({ ok: true });
      } catch (err) {
        console.error(`[room ${room.code}] failed to save chat message`, err);
        ack({ ok: false, error: "failed" });
      }
    });

    socket.on("chat-history", async (ack) => {
      if (typeof ack !== "function") return;
      const room = currentRoom();
      if (!room) return ack([]);
      try {
        const rows = await prisma.chatMessage.findMany({
          where: { meetingId: room.meetingId },
          orderBy: { createdAt: "desc" },
          take: CHAT_HISTORY,
        });
        ack(
          rows.reverse().map((m) => ({
            id: m.id,
            senderId: m.senderId,
            senderName: m.senderName,
            text: m.text,
            sentAt: m.createdAt.getTime(),
          })),
        );
      } catch (err) {
        console.error(`[room ${room.code}] failed to load chat history`, err);
        ack([]);
      }
    });

    // ---------- Host controls ----------
    /** Runs a host action only if this socket is the current host of the meeting it's in. */
    const hostOnly =
      <P>(action: (room: Room, payload: P) => HostResult | Promise<HostResult>) =>
      async (payload: P, ack: HostAck) => {
        const reply = typeof ack === "function" ? ack : noop;
        const room = currentRoom();
        if (!room) return reply({ ok: false, error: "not-in-room" });
        if (room.hostId !== socket.id) {
          console.warn(`[room ${room.code}] ${socket.id} tried a host action without being host`);
          return reply({ ok: false, error: "not-host" });
        }
        try {
          reply(await action(room, payload));
        } catch (err) {
          console.error(`[room ${room.code}] host action failed`, err);
          reply({ ok: false, error: "failed" });
        }
      };

    /** Another participant in the host's meeting. */
    const memberTarget = (room: Room, payload: unknown) => {
      const peerId = PeerPayload.safeParse(payload).data?.peerId;
      if (!peerId || peerId === socket.id || !room.members.includes(peerId)) return null;
      return socketOf(peerId) ?? null;
    };

    const waitingTarget = (room: Room, payload: unknown) => {
      const peerId = PeerPayload.safeParse(payload).data?.peerId;
      if (!peerId || !room.waiting.has(peerId)) return null;
      return socketOf(peerId) ?? null;
    };

    const admit = (room: Room, target: AppSocket) => {
      room.waiting.delete(target.id);
      room.admitted.add(target.id);
      target.emit("admitted");
    };

    socket.on(
      "host:mute",
      hostOnly((room, payload) => {
        const target = memberTarget(room, payload);
        if (!target) return { ok: false, error: "invalid-target" };
        if (target.data.state) target.data.state.audioEnabled = false;
        target.emit("muted-by-host");
        io.to(room.code).except(target.id).emit("peer-updated", { id: target.id, audioEnabled: false });
        console.log(`[room ${room.code}] host muted ${target.id}`);
        return { ok: true };
      }),
    );

    socket.on(
      "host:remove",
      hostOnly((room, payload) => {
        const target = memberTarget(room, payload);
        if (!target || target.data.user?.id === room.ownerId) return { ok: false, error: "invalid-target" };
        room.removedSockets.add(target.id);
        if (target.data.user) room.removedUsers.add(target.data.user.id);
        target.emit("removed");
        leaveRoom(target);
        console.log(`[room ${room.code}] host removed ${target.id}`);
        return { ok: true };
      }),
    );

    socket.on(
      "host:admit",
      hostOnly((room, payload) => {
        const target = waitingTarget(room, payload);
        if (!target) return { ok: false, error: "invalid-target" };
        admit(room, target);
        sendWaitingList(room);
        return { ok: true };
      }),
    );

    socket.on(
      "host:deny",
      hostOnly((room, payload) => {
        const target = waitingTarget(room, payload);
        if (!target) return { ok: false, error: "invalid-target" };
        room.waiting.delete(target.id);
        target.data.waitingIn = null;
        target.emit("denied");
        sendWaitingList(room);
        return { ok: true };
      }),
    );

    socket.on(
      "host:set-locked",
      hostOnly(async (room, payload) => {
        const locked = LockPayload.safeParse(payload).data?.locked;
        if (locked === undefined) return { ok: false, error: "invalid-target" };
        await prisma.meeting.update({ where: { id: room.meetingId }, data: { locked } });
        room.settings = { ...room.settings, locked };
        io.to(room.code).emit("settings-changed", room.settings);
        return { ok: true };
      }),
    );

    socket.on(
      "host:set-waiting-room",
      hostOnly(async (room, payload) => {
        const enabled = WaitingRoomPayload.safeParse(payload).data?.enabled;
        if (enabled === undefined) return { ok: false, error: "invalid-target" };
        await prisma.meeting.update({ where: { id: room.meetingId }, data: { waitingRoomEnabled: enabled } });
        room.settings = { ...room.settings, waitingRoomEnabled: enabled };
        // Turning it off lets everyone who was waiting in.
        if (!enabled) {
          for (const id of [...room.waiting.keys()]) {
            const target = socketOf(id);
            if (target) admit(room, target);
            else room.waiting.delete(id);
          }
          sendWaitingList(room);
        }
        io.to(room.code).emit("settings-changed", room.settings);
        return { ok: true };
      }),
    );

    socket.on(
      "host:end-meeting",
      hostOnly(async (room) => {
        await prisma.meeting.update({ where: { id: room.meetingId }, data: { endedAt: new Date() } });
        room.ended = true;
        rooms.delete(room.code);
        io.to(room.code).emit("meeting-ended");
        for (const id of room.waiting.keys()) {
          const target = socketOf(id);
          if (!target) continue;
          target.data.waitingIn = null;
          target.emit("meeting-ended");
        }
        for (const id of room.members) {
          const member = socketOf(id);
          if (!member) continue;
          member.data.roomCode = null;
          member.data.handRaisedAt = null;
          void member.leave(room.code);
        }
        console.log(`[room ${room.code}] ended by the host`);
        return { ok: true };
      }),
    );

    socket.on("leave-room", () => leaveRoom(socket));
    socket.on("disconnecting", () => leaveRoom(socket));
    socket.on("disconnect", (reason) => {
      console.log(`[socket] disconnected ${socket.id} (${reason})`);
    });
  });
}

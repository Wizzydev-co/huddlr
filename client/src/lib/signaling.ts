// Mirrors server/src/signaling.ts. Keep the two in sync.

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

/** ICE servers (STUN, plus TURN with short-lived credentials) the server hands out when you join. */
export interface IceConfig {
  iceServers: RTCIceServer[];
  iceTransportPolicy: RTCIceTransportPolicy;
}

export type JoinResult =
  | { status: "joined"; peers: PeerInfo[]; sharerId: string | null; hostId: string | null; settings: RoomSettings; ice: IceConfig }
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
  offer: (payload: { to: string; sdp: RTCSessionDescriptionInit }) => void;
  answer: (payload: { to: string; sdp: RTCSessionDescriptionInit }) => void;
  "ice-candidate": (payload: { to: string; candidate: RTCIceCandidateInit }) => void;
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
  offer: (payload: { from: string; sdp: RTCSessionDescriptionInit }) => void;
  answer: (payload: { from: string; sdp: RTCSessionDescriptionInit }) => void;
  "ice-candidate": (payload: { from: string; candidate: RTCIceCandidateInit }) => void;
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

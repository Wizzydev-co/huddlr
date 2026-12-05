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
  offer: (payload: { to: string; sdp: RTCSessionDescriptionInit }) => void;
  answer: (payload: { to: string; sdp: RTCSessionDescriptionInit }) => void;
  "ice-candidate": (payload: { to: string; candidate: RTCIceCandidateInit }) => void;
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
  offer: (payload: { from: string; sdp: RTCSessionDescriptionInit }) => void;
  answer: (payload: { from: string; sdp: RTCSessionDescriptionInit }) => void;
  "ice-candidate": (payload: { from: string; candidate: RTCIceCandidateInit }) => void;
  "share-changed": (payload: { sharerId: string | null }) => void;
  "chat-message": (message: ChatMessage) => void;
}

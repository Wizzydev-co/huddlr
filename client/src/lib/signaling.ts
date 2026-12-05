// Mirrors server/src/signaling.ts. Keep the two in sync.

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
  offer: (payload: { to: string; sdp: RTCSessionDescriptionInit }) => void;
  answer: (payload: { to: string; sdp: RTCSessionDescriptionInit }) => void;
  "ice-candidate": (payload: { to: string; candidate: RTCIceCandidateInit }) => void;
}

export interface ServerToClientEvents {
  "user-joined": (payload: PeerInfo) => void;
  "peer-updated": (payload: { id: string } & Partial<PeerState>) => void;
  "user-left": (payload: { socketId: string }) => void;
  offer: (payload: { from: string; sdp: RTCSessionDescriptionInit }) => void;
  answer: (payload: { from: string; sdp: RTCSessionDescriptionInit }) => void;
  "ice-candidate": (payload: { from: string; candidate: RTCIceCandidateInit }) => void;
}

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  ClientToServerEvents,
  HostResult,
  JoinError,
  PeerInfo,
  PeerState,
  RoomSettings,
  ServerToClientEvents,
  ShareResult,
  WaitingPerson,
} from "../lib/signaling";
import { socket } from "../lib/socket";

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
};

/**
 * Every connection carries exactly these transceivers, in this order (= m-line order on both sides).
 * Keeping them fixed means any of them can change with replaceTrack and no renegotiation.
 */
const ROLES = ["audio", "camera", "screen"] as const;
type TrackRole = (typeof ROLES)[number];
const kindOf = (role: TrackRole) => (role === "audio" ? "audio" : "video");

export type CallStatus =
  | "joining" // asked the server to join
  | "waiting" // in the waiting room until the host lets us in
  | "in-room" // joined; peers may or may not be present
  | JoinError // turned away (full, locked, removed, ended, …)
  | "denied" // the host didn't let us in
  | "left";

/** Statuses after which we stay out, even if the socket reconnects. */
const FINAL: CallStatus[] = ["removed", "ended", "denied", "left", "not-found", "invalid-room"];

/** What the host can do. The server checks we're the host and refuses otherwise. */
export interface HostActions {
  mute: (peerId: string) => Promise<HostResult>;
  remove: (peerId: string) => Promise<HostResult>;
  admit: (peerId: string) => Promise<HostResult>;
  deny: (peerId: string) => Promise<HostResult>;
  setLocked: (locked: boolean) => Promise<HostResult>;
  setWaitingRoom: (enabled: boolean) => Promise<HostResult>;
  endMeeting: () => Promise<HostResult>;
}

export interface RemoteParticipant extends PeerInfo {
  /** Camera + mic. Null until their media arrives. */
  stream: MediaStream | null;
  /** Their screen-share track (only shows a picture while they're sharing). */
  screenStream: MediaStream | null;
}

export interface UseWebRTCOptions {
  roomId: string;
  name: string;
  /** Tracks to send. Changing them swaps the track on every connection without renegotiating. */
  audioTrack: MediaStreamTrack | null;
  videoTrack: MediaStreamTrack | null;
  screenTrack: MediaStreamTrack | null;
  /** What to tell the others (drives their mic/camera-off indicators). */
  audioEnabled: boolean;
  videoEnabled: boolean;
  /** The host muted us. Turn the mic off; we can unmute ourselves later. */
  onMutedByHost?: () => void;
}

export interface UseWebRTCResult {
  status: CallStatus;
  /** Our socket id once joined (identifies us in share/hand/host state). */
  selfId: string | null;
  /** Socket id of the current host, or null if nobody is hosting. */
  hostId: string | null;
  settings: RoomSettings;
  /** People in the waiting room (only sent to the host). */
  waiting: WaitingPerson[];
  host: HostActions;
  /** Everyone else in the room, in join order. */
  participants: RemoteParticipant[];
  /** Who is sharing their screen right now, if anyone (may be us). */
  sharerId: string | null;
  /** When our hand went up (server time), or null. */
  handRaisedAt: number | null;
  /** Ask the server for the room's single screen-share slot. */
  requestShare: () => Promise<ShareResult>;
  /** Give the screen-share slot back. */
  releaseShare: () => void;
  setHandRaised: (raised: boolean) => void;
  /** Closes every peer connection and tells the server. Safe to call twice. Doesn't stop local media. */
  leave: () => void;
}

interface Peer {
  pc: RTCPeerConnection;
  /** Used when the remote side sends tracks without a stream id. */
  fallbackStreams: Record<"camera" | "screen", MediaStream>;
  /** ICE candidates that arrived before the remote description was set. */
  pendingCandidates: RTCIceCandidateInit[];
}

function roleOf(pc: RTCPeerConnection, transceiver: RTCRtpTransceiver): TrackRole | undefined {
  return ROLES[pc.getTransceivers().indexOf(transceiver)];
}

/**
 * Joins `roomId` over Socket.IO and manages one RTCPeerConnection per remote peer.
 *
 * Negotiation: whoever joins sends an offer to every peer already in the room;
 * existing peers only answer. That rule works unchanged for a full mesh.
 */
export function useWebRTC(options: UseWebRTCOptions): UseWebRTCResult {
  const { roomId, audioTrack, videoTrack, screenTrack } = options;
  const [status, setStatus] = useState<CallStatus>("joining");
  const [selfId, setSelfId] = useState<string | null>(null);
  const [participants, setParticipants] = useState<Record<string, RemoteParticipant>>({});
  const [sharerId, setSharerId] = useState<string | null>(null);
  const [handRaisedAt, setHandRaisedAt] = useState<number | null>(null);
  const [hostId, setHostId] = useState<string | null>(null);
  const [settings, setSettings] = useState<RoomSettings>({ locked: false, waitingRoomEnabled: false });
  const [waiting, setWaiting] = useState<WaitingPerson[]>([]);

  // Latest options, readable from socket handlers without re-subscribing.
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });

  const peersRef = useRef(new Map<string, Peer>());
  const joinedRef = useRef(false);
  const statusRef = useRef<CallStatus>("joining");
  const disposeRef = useRef<() => void>(() => {});

  useEffect(() => {
    let disposed = false;
    let joinRequested = false;
    const peers = peersRef.current;
    /** Stream ids other peers see our tracks under. Tracks are added per sender, not to these streams. */
    const outStreams = { camera: new MediaStream(), screen: new MediaStream() };
    const outStreamFor = (role: TrackRole) => (role === "screen" ? outStreams.screen : outStreams.camera);
    const trackFor = (role: TrackRole) =>
      role === "audio" ? latest.current.audioTrack : role === "camera" ? latest.current.videoTrack : latest.current.screenTrack;

    const changeStatus = (next: CallStatus) => {
      statusRef.current = next;
      setStatus(next);
    };
    changeStatus("joining");
    setParticipants({});
    setSharerId(null);
    setHandRaisedAt(null);
    setHostId(null);
    setWaiting([]);

    const upsertParticipant = (id: string, patch: Partial<RemoteParticipant>) => {
      setParticipants((prev) => {
        const current: RemoteParticipant = prev[id] ?? {
          id,
          name: "Guest",
          audioEnabled: true,
          videoEnabled: true,
          handRaisedAt: null,
          signedIn: false,
          stream: null,
          screenStream: null,
        };
        return { ...prev, [id]: { ...current, ...patch, id } };
      });
    };

    const removePeer = (peerId: string, keepParticipant = false) => {
      const peer = peers.get(peerId);
      if (peer) {
        peer.pc.onicecandidate = null;
        peer.pc.ontrack = null;
        peer.pc.onconnectionstatechange = null;
        peer.pc.close();
        peers.delete(peerId);
      }
      if (!keepParticipant) {
        setParticipants((prev) => {
          if (!(peerId in prev)) return prev;
          const next = { ...prev };
          delete next[peerId];
          return next;
        });
      }
    };

    const createPeer = (peerId: string, asOfferer: boolean): Peer => {
      removePeer(peerId, true);
      const pc = new RTCPeerConnection(RTC_CONFIG);
      const peer: Peer = {
        pc,
        fallbackStreams: { camera: new MediaStream(), screen: new MediaStream() },
        pendingCandidates: [],
      };
      peers.set(peerId, peer);

      if (asOfferer) {
        for (const role of ROLES) {
          pc.addTransceiver(trackFor(role) ?? kindOf(role), { direction: "sendrecv", streams: [outStreamFor(role)] });
        }
      }

      pc.onicecandidate = (event) => {
        if (event.candidate) socket.emit("ice-candidate", { to: peerId, candidate: event.candidate.toJSON() });
      };

      pc.ontrack = (event) => {
        const role = roleOf(pc, event.transceiver);
        if (!role) return;
        const group = role === "screen" ? "screen" : "camera";
        let remote = event.streams[0];
        if (!remote) {
          remote = peer.fallbackStreams[group];
          if (!remote.getTracks().includes(event.track)) remote.addTrack(event.track);
        }
        upsertParticipant(peerId, group === "screen" ? { screenStream: remote } : { stream: remote });
      };

      pc.onconnectionstatechange = () => {
        console.log(`[webrtc] ${peerId} ${pc.connectionState}`);
      };

      return peer;
    };

    const setRemoteDescription = async (peer: Peer, sdp: RTCSessionDescriptionInit) => {
      await peer.pc.setRemoteDescription(sdp);
      for (const candidate of peer.pendingCandidates.splice(0)) {
        await peer.pc.addIceCandidate(candidate).catch((err) => console.warn("[webrtc] addIceCandidate", err));
      }
    };

    const callPeer = async (peerId: string) => {
      const peer = createPeer(peerId, true);
      const offer = await peer.pc.createOffer();
      await peer.pc.setLocalDescription(offer);
      socket.emit("offer", { to: peerId, sdp: peer.pc.localDescription!.toJSON() });
    };

    const onOffer: ServerToClientEvents["offer"] = async ({ from, sdp }) => {
      if (disposed || !joinedRef.current) return;
      try {
        const peer = createPeer(from, false);
        await setRemoteDescription(peer, sdp);
        // The offer created one transceiver per m-line, in ROLES order; send our tracks on them.
        for (const transceiver of peer.pc.getTransceivers()) {
          const role = roleOf(peer.pc, transceiver);
          if (!role) continue;
          transceiver.direction = "sendrecv";
          await transceiver.sender.replaceTrack(trackFor(role));
          if ("setStreams" in transceiver.sender) transceiver.sender.setStreams(outStreamFor(role));
        }
        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);
        socket.emit("answer", { to: from, sdp: peer.pc.localDescription!.toJSON() });
      } catch (err) {
        console.error("[webrtc] failed to answer", from, err);
      }
    };

    const onAnswer: ServerToClientEvents["answer"] = async ({ from, sdp }) => {
      const peer = peers.get(from);
      if (!peer) return;
      try {
        await setRemoteDescription(peer, sdp);
      } catch (err) {
        console.error("[webrtc] failed to apply answer", from, err);
      }
    };

    const onIceCandidate: ServerToClientEvents["ice-candidate"] = async ({ from, candidate }) => {
      const peer = peers.get(from);
      if (!peer) return;
      if (!peer.pc.remoteDescription) {
        peer.pendingCandidates.push(candidate);
        return;
      }
      await peer.pc.addIceCandidate(candidate).catch((err) => console.warn("[webrtc] addIceCandidate", err));
    };

    const onUserJoined: ServerToClientEvents["user-joined"] = (info) => {
      if (joinedRef.current) upsertParticipant(info.id, info);
    };

    const onPeerUpdated: ServerToClientEvents["peer-updated"] = ({ id, ...changes }) => {
      setParticipants((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], ...changes } } : prev));
    };

    const onUserLeft: ServerToClientEvents["user-left"] = ({ socketId }) => {
      removePeer(socketId);
    };

    const onShareChanged: ServerToClientEvents["share-changed"] = ({ sharerId }) => {
      if (joinedRef.current) setSharerId(sharerId);
    };

    const onHostChanged: ServerToClientEvents["host-changed"] = ({ hostId }) => {
      if (!joinedRef.current) return;
      setHostId(hostId);
      if (hostId !== socket.id) setWaiting([]);
    };
    const onSettingsChanged: ServerToClientEvents["settings-changed"] = (next) => {
      if (joinedRef.current) setSettings(next);
    };
    const onWaitingList: ServerToClientEvents["waiting-list"] = ({ waiting }) => setWaiting(waiting);
    const onAdmitted = () => {
      if (statusRef.current === "waiting") join();
    };
    const onDenied = () => {
      if (statusRef.current === "waiting") changeStatus("denied");
    };
    const onMutedByHost = () => {
      if (joinedRef.current) latest.current.onMutedByHost?.();
    };
    /** Removed or the meeting ended: drop every connection and stay out. */
    const kickedOut = (reason: "removed" | "ended") => {
      joinedRef.current = false;
      [...peers.keys()].forEach((id) => removePeer(id));
      setParticipants({});
      setSharerId(null);
      setHandRaisedAt(null);
      setHostId(null);
      setWaiting([]);
      changeStatus(reason);
    };
    const onRemoved = () => kickedOut("removed");
    const onMeetingEnded = () => kickedOut("ended");

    const currentState = (): PeerState => ({
      name: latest.current.name,
      audioEnabled: latest.current.audioEnabled,
      videoEnabled: latest.current.videoEnabled,
    });

    const join = () => {
      if (disposed) return;
      if (statusRef.current !== "waiting") changeStatus("joining");
      joinRequested = true;
      socket.emit("join-room", { roomId, ...currentState() }, (result) => {
        if (disposed || FINAL.includes(statusRef.current)) return;
        if (result.status === "rejected") {
          changeStatus(result.error);
          return;
        }
        if (result.status === "waiting") {
          changeStatus("waiting");
          return;
        }
        joinedRef.current = true;
        setSelfId(socket.id ?? null);
        setSharerId(result.sharerId);
        setHostId(result.hostId);
        setSettings(result.settings);
        setHandRaisedAt(null);
        changeStatus("in-room");
        for (const info of result.peers) {
          upsertParticipant(info.id, info);
          callPeer(info.id).catch((err) => console.error("[webrtc] failed to call", info.id, err));
        }
      });
    };

    // After a reconnect we have a new socket id and the others have dropped us,
    // so start over with fresh connections.
    const onReconnect = () => {
      if (FINAL.includes(statusRef.current)) return;
      joinedRef.current = false;
      [...peers.keys()].forEach((id) => removePeer(id));
      join();
    };

    socket.on("offer", onOffer);
    socket.on("answer", onAnswer);
    socket.on("ice-candidate", onIceCandidate);
    socket.on("user-joined", onUserJoined);
    socket.on("peer-updated", onPeerUpdated);
    socket.on("user-left", onUserLeft);
    socket.on("share-changed", onShareChanged);
    socket.on("host-changed", onHostChanged);
    socket.on("settings-changed", onSettingsChanged);
    socket.on("waiting-list", onWaitingList);
    socket.on("admitted", onAdmitted);
    socket.on("denied", onDenied);
    socket.on("muted-by-host", onMutedByHost);
    socket.on("removed", onRemoved);
    socket.on("meeting-ended", onMeetingEnded);
    socket.on("connect", onReconnect);

    // If the socket isn't connected yet, onReconnect joins once it is.
    if (socket.connected) join();

    const dispose = () => {
      if (disposed) return;
      disposed = true;
      socket.off("offer", onOffer);
      socket.off("answer", onAnswer);
      socket.off("ice-candidate", onIceCandidate);
      socket.off("user-joined", onUserJoined);
      socket.off("peer-updated", onPeerUpdated);
      socket.off("user-left", onUserLeft);
      socket.off("share-changed", onShareChanged);
      socket.off("host-changed", onHostChanged);
      socket.off("settings-changed", onSettingsChanged);
      socket.off("waiting-list", onWaitingList);
      socket.off("admitted", onAdmitted);
      socket.off("denied", onDenied);
      socket.off("muted-by-host", onMutedByHost);
      socket.off("removed", onRemoved);
      socket.off("meeting-ended", onMeetingEnded);
      socket.off("connect", onReconnect);
      [...peers.keys()].forEach((id) => removePeer(id));
      // Socket.IO delivers in order, so this lands after our join even if its ack hasn't arrived.
      // The server also releases our screen-share slot and lowers our hand.
      if (joinRequested && socket.connected) socket.emit("leave-room");
      joinedRef.current = false;
    };
    disposeRef.current = dispose;
    return dispose;
  }, [roomId]);

  // Swap tracks on every connection when a device changes, the camera turns on/off, or sharing starts/stops.
  useEffect(() => {
    const tracks: Record<TrackRole, MediaStreamTrack | null> = { audio: audioTrack, camera: videoTrack, screen: screenTrack };
    for (const peer of peersRef.current.values()) {
      for (const transceiver of peer.pc.getTransceivers()) {
        const role = roleOf(peer.pc, transceiver);
        if (!role || transceiver.currentDirection === "stopped") continue;
        if (transceiver.sender.track === tracks[role]) continue;
        transceiver.sender.replaceTrack(tracks[role]).catch((err) => console.error("[webrtc] replaceTrack failed", err));
      }
    }
  }, [audioTrack, videoTrack, screenTrack]);

  // Keep the others' name and mic/camera indicators current.
  const { name, audioEnabled, videoEnabled } = options;
  useEffect(() => {
    if (joinedRef.current) socket.emit("update-state", { name, audioEnabled, videoEnabled });
  }, [name, audioEnabled, videoEnabled]);

  const requestShare = useCallback(
    () =>
      new Promise<ShareResult>((resolve) => {
        if (!joinedRef.current) {
          resolve({ ok: false, sharerId: "", sharerName: "" });
          return;
        }
        socket.emit("start-share", resolve);
      }),
    [],
  );

  const releaseShare = useCallback(() => {
    if (joinedRef.current) socket.emit("stop-share");
  }, []);

  const setHandRaised = useCallback((raised: boolean) => {
    if (!joinedRef.current) return;
    setHandRaisedAt(raised ? Date.now() : null); // optimistic; the server's time replaces it
    socket.emit("set-hand", { raised }, (at) => setHandRaisedAt(at));
  }, []);

  const leave = useCallback(() => {
    disposeRef.current();
    setParticipants({});
    setSharerId(null);
    setHandRaisedAt(null);
    setHostId(null);
    setWaiting([]);
    statusRef.current = "left";
    setStatus("left");
  }, []);

  const host = useMemo<HostActions>(() => {
    type HostEvent = Extract<keyof ClientToServerEvents, `host:${string}`>;
    const send = (event: HostEvent, payload: object) =>
      new Promise<HostResult>((resolve) => {
        if (!joinedRef.current) {
          resolve({ ok: false, error: "not-in-room" });
          return;
        }
        (socket.emit as (e: string, p: object, ack: (r: HostResult) => void) => void)(event, payload, resolve);
      });
    return {
      mute: (peerId) => send("host:mute", { peerId }),
      remove: (peerId) => send("host:remove", { peerId }),
      admit: (peerId) => send("host:admit", { peerId }),
      deny: (peerId) => send("host:deny", { peerId }),
      setLocked: (locked) => send("host:set-locked", { locked }),
      setWaitingRoom: (enabled) => send("host:set-waiting-room", { enabled }),
      endMeeting: () => send("host:end-meeting", {}),
    };
  }, []);

  return {
    status,
    selfId,
    hostId,
    settings,
    waiting,
    host,
    participants: Object.values(participants),
    sharerId,
    handRaisedAt,
    requestShare,
    releaseShare,
    setHandRaised,
    leave,
  };
}

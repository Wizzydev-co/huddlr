import {
  ConnectionQuality as LiveKitQuality,
  Room,
  RoomEvent,
  Track,
  type LocalTrackPublication,
  type Participant,
  type RemoteParticipant as LiveKitParticipant,
  type RemoteTrack,
} from "livekit-client";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  ClientToServerEvents,
  HostResult,
  JoinError,
  MediaAccess,
  PeerInfo,
  PeerState,
  RoomSettings,
  ServerToClientEvents,
  ShareResult,
  WaitingPerson,
} from "../lib/signaling";
import { socket } from "../lib/socket";

const STATS_INTERVAL_MS = 2000;
/** Attempts to get back into LiveKit after it gave up reconnecting on its own. */
const MAX_MEDIA_REJOINS = 3;
/** How long one publish / replace / unpublish may take before the next update goes ahead. */
const SYNC_STEP_TIMEOUT_MS = 15_000;

/** Connection to one other participant, as shown on their tile. */
export type PeerConnectionState = "connecting" | "connected" | "reconnecting" | "failed";

export interface ConnectionQuality {
  level: "good" | "fair" | "poor";
  /** Round-trip time to the media server in milliseconds, if known. */
  rttMs: number | null;
  /** Share of this person's packets lost over the last few seconds (0–100). */
  lossPercent: number;
  /** Going through a TURN relay rather than straight to the media server. */
  relayed: boolean;
}

function rateQuality(rttMs: number | null, lossPercent: number): ConnectionQuality["level"] {
  const rtt = rttMs ?? 0;
  if (lossPercent < 2 && rtt < 250) return "good";
  if (lossPercent < 8 && rtt < 500) return "fair";
  return "poor";
}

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
  /** Their screen share (only shows a picture while they're sharing). */
  screenStream: MediaStream | null;
  connection: PeerConnectionState;
  quality: ConnectionQuality | null;
}

export interface UseCallOptions {
  roomId: string;
  name: string;
  /** Tracks to send. Changing them swaps what's published without reconnecting. */
  audioTrack: MediaStreamTrack | null;
  videoTrack: MediaStreamTrack | null;
  screenTrack: MediaStreamTrack | null;
  /** What to tell the others (drives their mic/camera-off indicators). */
  audioEnabled: boolean;
  videoEnabled: boolean;
  /** The host muted us. Turn the mic off; we can unmute ourselves later. */
  onMutedByHost?: () => void;
}

export interface UseCallResult {
  status: CallStatus;
  /** Our socket id once joined (identifies us in share/hand/host state, and in LiveKit). */
  selfId: string | null;
  /** Socket id of the current host, or null if nobody is hosting. */
  hostId: string | null;
  settings: RoomSettings;
  /** People in the waiting room (only sent to the host). */
  waiting: WaitingPerson[];
  host: HostActions;
  /** False while the connection to our server is down (audio and video keep going meanwhile). */
  serverConnected: boolean;
  /** Why audio and video aren't working, if they aren't. */
  mediaError: string | null;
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
  /** Disconnects audio/video and tells the server. Safe to call twice. Doesn't stop local media. */
  leave: () => void;
}

const SOURCES = [Track.Source.Microphone, Track.Source.Camera, Track.Source.ScreenShare] as const;
type PublishedSource = (typeof SOURCES)[number];

/**
 * Joins `roomId` over Socket.IO (membership, host controls, chat, hands) and carries audio and
 * video through LiveKit. The server hands out a LiveKit token when it lets us in; our LiveKit
 * identity is our socket id, so both sides agree on who is who.
 */
export function useCall(options: UseCallOptions): UseCallResult {
  const { roomId, audioTrack, videoTrack, screenTrack } = options;
  const [status, setStatus] = useState<CallStatus>("joining");
  const [selfId, setSelfId] = useState<string | null>(null);
  const [participants, setParticipants] = useState<Record<string, RemoteParticipant>>({});
  const [sharerId, setSharerId] = useState<string | null>(null);
  const [handRaisedAt, setHandRaisedAt] = useState<number | null>(null);
  const [hostId, setHostId] = useState<string | null>(null);
  const [settings, setSettings] = useState<RoomSettings>({ locked: false, waitingRoomEnabled: false });
  const [waiting, setWaiting] = useState<WaitingPerson[]>([]);
  const [serverConnected, setServerConnected] = useState(socket.connected);
  const [mediaError, setMediaError] = useState<string | null>(null);

  // Latest options, readable from event handlers without re-subscribing.
  const latest = useRef(options);
  useLayoutEffect(() => {
    latest.current = options;
  });

  const roomRef = useRef<Room | null>(null);
  /** Publishes our current tracks to LiveKit (set while connected). */
  const syncTracksRef = useRef<() => void>(() => {});
  const joinedRef = useRef(false);
  const statusRef = useRef<CallStatus>("joining");
  const disposeRef = useRef<() => void>(() => {});

  useEffect(() => {
    let disposed = false;
    let joinRequested = false;
    /** Packet counters from the previous stats sample, per participant, to work out recent loss. */
    const lastPackets = new Map<string, { lost: number; received: number }>();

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
    setMediaError(null);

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
          connection: "connecting",
          quality: null,
        };
        return { ...prev, [id]: { ...current, ...patch, id } };
      });
    };
    /** Only touches people the server says are in the meeting. */
    const patchParticipant = (id: string, patch: Partial<RemoteParticipant>) =>
      setParticipants((prev) => (prev[id] ? { ...prev, [id]: { ...prev[id], ...patch } } : prev));
    const patchAll = (patch: (p: RemoteParticipant) => Partial<RemoteParticipant>) =>
      setParticipants((prev) => Object.fromEntries(Object.entries(prev).map(([id, p]) => [id, { ...p, ...patch(p) }])));

    const removeParticipant = (id: string) => {
      lastPackets.delete(id);
      setParticipants((prev) => {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      });
    };

    // ---------- LiveKit: audio and video ----------

    /** Rebuilds someone's camera+mic and screen streams from what we're subscribed to. */
    const refreshStreams = (participant: LiveKitParticipant) => {
      const tracksFor = (sources: Track.Source[]) =>
        [...participant.trackPublications.values()]
          .filter((pub) => sources.includes(pub.source) && pub.track)
          .map((pub) => pub.track!.mediaStreamTrack);
      const camera = tracksFor([Track.Source.Camera, Track.Source.Microphone]);
      const screen = tracksFor([Track.Source.ScreenShare, Track.Source.ScreenShareAudio]);
      patchParticipant(participant.identity, {
        stream: camera.length ? new MediaStream(camera) : null,
        screenStream: screen.length ? new MediaStream(screen) : null,
      });
    };

    /** Publish, swap or unpublish our tracks so LiveKit sends exactly what we have now. */
    let syncing = Promise.resolve();
    const syncTracks = () => {
      syncing = syncing.then(async () => {
        const room = roomRef.current;
        if (!room || disposed) return;
        // One stuck publish (say, on a connection that just died) mustn't block every later update.
        const settle = (step: Promise<unknown>) =>
          Promise.race([step, new Promise((_, reject) => window.setTimeout(() => reject(new Error("timed out")), SYNC_STEP_TIMEOUT_MS))]);
        const wanted: Record<PublishedSource, MediaStreamTrack | null> = {
          [Track.Source.Microphone]: latest.current.audioTrack,
          [Track.Source.Camera]: latest.current.videoTrack,
          [Track.Source.ScreenShare]: latest.current.screenTrack,
        };
        for (const source of SOURCES) {
          const track = wanted[source];
          const pub = room.localParticipant.getTrackPublication(source) as LocalTrackPublication | undefined;
          try {
            if (track && track.readyState === "live") {
              if (!pub?.track) await settle(room.localParticipant.publishTrack(track, { source, name: source }));
              else if (pub.track.mediaStreamTrack !== track) await settle(pub.track.replaceTrack(track, true));
            } else if (pub?.track) {
              // The track belongs to useLocalMedia / useScreenShare: don't let LiveKit stop it.
              await settle(room.localParticipant.unpublishTrack(pub.track, false));
            }
          } catch (err) {
            console.error(`[livekit] couldn't update ${source}`, err);
          }
        }
      });
    };

    let mediaRejoins = 0;
    const connectMedia = async (access: MediaAccess | null) => {
      if (disposed) return;
      if (!access) {
        setMediaError("Audio and video aren't set up on this server.");
        patchAll(() => ({ connection: "failed" }));
        return;
      }
      const room = new Room({
        // We play remote tracks in our own <video> elements, so LiveKit can't see their size.
        adaptiveStream: false,
        dynacast: true,
        // Tracks come from useLocalMedia / useScreenShare, which decide when to stop them.
        stopLocalTrackOnUnpublish: false,
        // We leave on pagehide ourselves (and tell our server too).
        disconnectOnPageLeave: false,
      });
      roomRef.current = room;
      // A new connection starts with a clean queue (anything left belongs to the old one).
      syncing = Promise.resolve();
      let leftOnPurpose = false;
      const thisRoom = () => roomRef.current === room && !disposed;

      room
        .on(RoomEvent.ParticipantConnected, (p) => patchParticipant(p.identity, { connection: "connected" }))
        .on(RoomEvent.ParticipantDisconnected, (p) => {
          // Still in the meeting as far as our server knows: their media dropped.
          patchParticipant(p.identity, { connection: "reconnecting", stream: null, screenStream: null, quality: null });
        })
        .on(RoomEvent.TrackSubscribed, (_track: RemoteTrack, _pub, p) => {
          patchParticipant(p.identity, { connection: "connected" });
          refreshStreams(p);
        })
        .on(RoomEvent.TrackUnsubscribed, (_track, _pub, p) => refreshStreams(p))
        .on(RoomEvent.ConnectionQualityChanged, (quality: LiveKitQuality, p: Participant) => {
          if (p.identity === room.localParticipant.identity) return;
          if (quality === LiveKitQuality.Lost) patchParticipant(p.identity, { connection: "reconnecting" });
          else if (room.remoteParticipants.has(p.identity)) patchParticipant(p.identity, { connection: "connected" });
        })
        // Our own connection to LiveKit dropped: everyone shows "Reconnecting…" until it's back.
        .on(RoomEvent.Reconnecting, () => thisRoom() && patchAll(() => ({ connection: "reconnecting" })))
        .on(RoomEvent.Reconnected, () => {
          if (!thisRoom()) return;
          patchAll((p) => ({ connection: room.remoteParticipants.has(p.id) ? "connected" : "connecting" }));
          syncTracks();
        })
        .on(RoomEvent.Disconnected, () => {
          if (!thisRoom() || leftOnPurpose) return;
          roomRef.current = null;
          // LiveKit gave up (or the server closed the room): get a fresh token and try again.
          if (!joinedRef.current || mediaRejoins >= MAX_MEDIA_REJOINS) {
            patchAll(() => ({ connection: "failed", stream: null, screenStream: null }));
            return;
          }
          mediaRejoins++;
          patchAll(() => ({ connection: "reconnecting" }));
          window.setTimeout(() => {
            if (disposed || !joinedRef.current || !socket.connected) return;
            socket.emit("media-token", (fresh) => void connectMedia(fresh));
          }, 1000 * mediaRejoins);
        });

      disconnectMediaRef = () => {
        leftOnPurpose = true;
        if (roomRef.current === room) roomRef.current = null;
        // false: the camera and mic belong to useLocalMedia, which keeps them for the next connection.
        void room.disconnect(false);
      };

      try {
        await room.connect(access.url, access.token, forceRelay() ? { rtcConfig: { iceTransportPolicy: "relay" } } : undefined);
      } catch (err) {
        // A connection we replaced or left on purpose is cancelled: nothing went wrong.
        if (!thisRoom()) return;
        console.error("[livekit] couldn't connect", err);
        roomRef.current = null;
        setMediaError("Couldn't connect audio and video. Check your connection and try rejoining.");
        patchAll(() => ({ connection: "failed" }));
        return;
      }
      if (!thisRoom()) {
        void room.disconnect(false);
        return;
      }
      mediaRejoins = 0;
      setMediaError(null);
      // Handy in the console, and used by the end-to-end test to simulate network trouble.
      (window as unknown as { __livekitRoom?: Room }).__livekitRoom = room;
      for (const p of room.remoteParticipants.values()) {
        patchParticipant(p.identity, { connection: "connected" });
        refreshStreams(p);
      }
      syncTracks();
    };
    let disconnectMediaRef = () => {};
    const disconnectMedia = () => {
      disconnectMediaRef();
      disconnectMediaRef = () => {};
    };
    syncTracksRef.current = syncTracks;

    // ---------- Our server: membership, presence, host controls ----------

    const onUserJoined: ServerToClientEvents["user-joined"] = (info) => {
      if (!joinedRef.current) return;
      const inLiveKit = roomRef.current?.remoteParticipants.get(info.id);
      upsertParticipant(info.id, { ...info, connection: inLiveKit ? "connected" : "connecting" });
      if (inLiveKit) refreshStreams(inLiveKit);
    };

    const onPeerUpdated: ServerToClientEvents["peer-updated"] = ({ id, ...changes }) => patchParticipant(id, changes);
    const onUserLeft: ServerToClientEvents["user-left"] = ({ socketId }) => removeParticipant(socketId);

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
    /** Removed or the meeting ended: disconnect and stay out. */
    const kickedOut = (reason: "removed" | "ended") => {
      joinedRef.current = false;
      disconnectMedia();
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
        setParticipants({});
        for (const info of result.peers) upsertParticipant(info.id, info);
        disconnectMedia();
        void connectMedia(result.media);
      });
    };

    // After a reconnect we have a new socket id (and so a new LiveKit identity), and the others
    // have dropped us: rejoin and reconnect audio and video.
    const onReconnect = () => {
      setServerConnected(true);
      if (FINAL.includes(statusRef.current)) return;
      joinedRef.current = false;
      disconnectMedia();
      join();
    };
    // Audio and video keep going through LiveKit while our server is unreachable.
    const onDisconnect = () => setServerConnected(false);

    // Closing the tab: leave right away rather than after a timeout.
    const onPageHide = () => dispose();
    // Coming back from the back/forward cache: the meeting state is stale, so start over.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onPageHide);
    window.addEventListener("pageshow", onPageShow);

    // Connection quality for each participant, from the WebRTC stats of their tracks.
    const statsTimer = window.setInterval(() => {
      const room = roomRef.current;
      if (!room) return;
      for (const p of room.remoteParticipants.values()) {
        void sampleQuality(p, lastPackets).then((quality) => {
          if (quality && roomRef.current === room) patchParticipant(p.identity, { quality });
        });
      }
    }, STATS_INTERVAL_MS);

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
    socket.on("disconnect", onDisconnect);

    // If the socket isn't connected yet, onReconnect joins once it is.
    if (socket.connected) join();

    const dispose = () => {
      if (disposed) return;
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
      socket.off("disconnect", onDisconnect);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      window.clearInterval(statsTimer);
      disconnectMedia();
      disposed = true;
      syncTracksRef.current = () => {};
      // Socket.IO delivers in order, so this lands after our join even if its ack hasn't arrived.
      // The server also releases our screen-share slot and lowers our hand.
      if (joinRequested && socket.connected) socket.emit("leave-room");
      joinedRef.current = false;
    };
    disposeRef.current = dispose;
    return dispose;
  }, [roomId]);

  // Publish whatever we're sending now: device switches, camera on/off, screen share start/stop.
  useEffect(() => {
    syncTracksRef.current();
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
    serverConnected,
    mediaError,
    participants: Object.values(participants),
    sharerId,
    handRaisedAt,
    requestShare,
    releaseShare,
    setHandRaised,
    leave,
  };
}

/** Round-trip time, recent packet loss and relay use for what we receive from one participant. */
/**
 * Debug switch: send all media through LiveKit's TURN servers, as on a network that blocks
 * direct connections. Turn on with localStorage.setItem("huddlr:forceRelay", "1") and rejoin.
 */
function forceRelay(): boolean {
  try {
    return localStorage.getItem("huddlr:forceRelay") === "1";
  } catch {
    return false;
  }
}

async function sampleQuality(
  participant: LiveKitParticipant,
  lastPackets: Map<string, { lost: number; received: number }>,
): Promise<ConnectionQuality | null> {
  const tracks = [...participant.trackPublications.values()].map((pub) => pub.track).filter(Boolean) as RemoteTrack[];
  if (!tracks.length) return null;
  let rttMs: number | null = null;
  let relayed = false;
  let lost = 0;
  let received = 0;
  for (const track of tracks) {
    let stats: RTCStatsReport | undefined;
    try {
      stats = await track.getRTCStatsReport();
    } catch {
      continue;
    }
    if (!stats) continue;
    let selectedPairId: string | undefined;
    stats.forEach((report) => {
      if (report.type === "transport" && report.selectedCandidatePairId) selectedPairId = report.selectedCandidatePairId;
    });
    stats.forEach((report) => {
      if (report.type === "candidate-pair" && (report.id === selectedPairId || (!selectedPairId && report.nominated && report.state === "succeeded"))) {
        if (typeof report.currentRoundTripTime === "number") rttMs = Math.round(report.currentRoundTripTime * 1000);
        relayed ||= stats!.get(report.localCandidateId)?.candidateType === "relay";
      }
      if (report.type === "inbound-rtp") {
        lost += report.packetsLost ?? 0;
        received += report.packetsReceived ?? 0;
      }
    });
  }
  const previous = lastPackets.get(participant.identity);
  lastPackets.set(participant.identity, { lost, received });
  const dLost = previous ? Math.max(0, lost - previous.lost) : 0;
  const dReceived = previous ? Math.max(0, received - previous.received) : 0;
  const lossPercent = dLost + dReceived > 0 ? Math.round((dLost / (dLost + dReceived)) * 1000) / 10 : 0;
  return { level: rateQuality(rttMs, lossPercent), rttMs, lossPercent, relayed };
}

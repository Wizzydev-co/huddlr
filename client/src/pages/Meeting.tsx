import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import ChatPanel from "../components/ChatPanel";
import HostControls from "../components/HostControls";
import { ChatIcon, CloseIcon, CrownIcon, HandIcon, LockIcon, PeopleIcon, ScreenShareIcon, SettingsIcon } from "../components/Icons";
import MediaErrors from "../components/MediaErrors";
import Notice from "../components/Notice";
import ParticipantsPanel, { type ParticipantRow } from "../components/ParticipantsPanel";
import SettingsDialog from "../components/SettingsDialog";
import SidePanel from "../components/SidePanel";
import ToggleButton from "../components/ToggleButton";
import VideoTile from "../components/VideoTile";
import { useActiveSpeaker, type AudioSource } from "../hooks/useActiveSpeaker";
import { useChat } from "../hooks/useChat";
import type { LocalMedia } from "../hooks/useLocalMedia";
import { canShareScreen, useScreenShare } from "../hooks/useScreenShare";
import { useCall, type CallStatus } from "../hooks/useCall";
import { useAuth } from "../lib/auth";

type Panel = "chat" | "people" | null;

export default function Meeting({ roomId, media, name }: { roomId: string; media: LocalMedia; name: string }) {
  const navigate = useNavigate();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [screenTrack, setScreenTrack] = useState<MediaStreamTrack | null>(null);
  /** A short message at the top of the meeting (muted by the host, became host). */
  const [banner, setBanner] = useState<string | null>(null);
  const { user } = useAuth();

  const micOn = media.audioEnabled && !!media.audioTrack;
  const camOn = media.videoEnabled && !!media.videoTrack;

  const rtc = useCall({
    roomId,
    name,
    audioTrack: media.audioTrack,
    videoTrack: media.videoTrack,
    screenTrack,
    audioEnabled: micOn,
    videoEnabled: camOn,
    onMutedByHost: () => {
      media.muteAudio();
      setBanner("The host muted you. You can unmute yourself when you're ready.");
    },
  });
  const { status, selfId, participants, sharerId, handRaisedAt, hostId } = rtc;
  const isHost = !!selfId && hostId === selfId;

  // Tell someone when the host role passes to them.
  const previousHost = useRef<string | null>(null);
  const endedByMe = useRef(false);
  useEffect(() => {
    if (isHost && previousHost.current && previousHost.current !== selfId) setBanner("The host left, so you're the host now.");
    previousHost.current = hostId;
    if (isHost) endedByMe.current = false;
  }, [hostId, isHost, selfId]);

  const screen = useScreenShare({
    track: screenTrack,
    setTrack: setScreenTrack,
    selfId,
    sharerId,
    requestShare: rtc.requestShare,
    releaseShare: rtc.releaseShare,
  });

  const chat = useChat({ joined: status === "in-room", selfId, open: panel === "chat" });

  // Who's talking: our own mic plus each remote stream's audio.
  const selfKey = selfId ?? "self";
  const audioSources = useMemo<AudioSource[]>(
    () => [
      { id: selfKey, track: media.audioTrack },
      ...participants.map((p) => ({ id: p.id, track: p.stream?.getAudioTracks()[0] ?? null })),
    ],
    [selfKey, media.audioTrack, participants],
  );
  const speakerId = useActiveSpeaker(audioSources);

  // Turned away or the meeting is over: release the camera and mic straight away.
  const { stopAll } = media;
  const { stop: stopScreen } = screen;
  const finished = !!NOTICES[status];
  useEffect(() => {
    if (finished) {
      stopScreen();
      stopAll();
    }
  }, [finished, stopAll, stopScreen]);

  const ownScreenStream = useMemo(() => (screenTrack ? new MediaStream([screenTrack]) : null), [screenTrack]);

  const handleLeave = () => {
    screen.stop();
    rtc.leave();
    media.stopAll();
    navigate("/");
  };

  const notice = NOTICES[status];
  if (notice) {
    if (status === "ended" && endedByMe.current) {
      return <Notice title="Meeting ended">You ended the meeting for everyone.</Notice>;
    }
    return <Notice title={notice.title}>{notice.body}</Notice>;
  }
  if (status === "waiting") {
    return (
      <section className="mx-auto flex max-w-md flex-1 flex-col items-center justify-center gap-4 px-6 text-center" aria-live="polite">
        <span className="h-3 w-3 animate-pulse rounded-full bg-accent" aria-hidden />
        <h1 className="text-xl font-semibold">Waiting for the host to let you in</h1>
        <p className="text-text-muted">
          You'll join <span className="font-mono text-text">{roomId}</span> as soon as the host admits you.
        </p>
        <button onClick={handleLeave} className="rounded-lg border border-border px-4 py-2 hover:bg-surface-overlay">
          Leave
        </button>
      </section>
    );
  }

  const selfPresenting = !!sharerId && sharerId === selfId;
  const presenter = selfPresenting ? null : participants.find((p) => p.id === sharerId);
  const presenting = selfPresenting || !!presenter;
  const spotlightStream = selfPresenting ? ownScreenStream : (presenter?.screenStream ?? null);
  const presenterName = selfPresenting ? "You" : (presenter?.name ?? "");

  const rows: ParticipantRow[] = [
    {
      id: selfKey,
      name,
      isSelf: true,
      isHost,
      signedIn: !!user,
      audioEnabled: micOn,
      videoEnabled: camOn,
      handRaisedAt,
      presenting: selfPresenting,
      speaking: speakerId === selfKey,
    },
    ...participants.map((p) => ({
      id: p.id,
      name: p.name,
      isSelf: false,
      isHost: p.id === hostId,
      signedIn: p.signedIn,
      audioEnabled: p.audioEnabled,
      videoEnabled: p.videoEnabled,
      handRaisedAt: p.handRaisedAt,
      presenting: p.id === sharerId,
      speaking: speakerId === p.id,
    })),
  ];

  const tileClass = presenting ? "aspect-video w-44 shrink-0 sm:w-56 lg:w-full" : "aspect-video";
  const tiles = (
    <>
      <VideoTile
        stream={media.previewStream}
        label={`${name} (You)`}
        muted
        mirrored
        videoOff={!camOn}
        audioOff={!micOn}
        handRaised={handRaisedAt !== null}
        speaking={speakerId === selfKey}
        className={tileClass}
      />
      {participants.map((p) => (
        <VideoTile
          key={p.id}
          stream={p.stream}
          label={p.name}
          videoOff={!p.videoEnabled}
          audioOff={!p.audioEnabled}
          handRaised={p.handRaisedAt !== null}
          speaking={speakerId === p.id}
          sinkId={media.selected.audioOutputId ?? ""}
          placeholder={p.stream ? undefined : "Connecting…"}
          connection={p.connection}
          quality={p.quality}
          className={tileClass}
        />
      ))}
    </>
  );

  const togglePanel = (which: Exclude<Panel, null>) => setPanel((cur) => (cur === which ? null : which));
  const someoneElsePresenting = !!presenter;

  return (
    <div className="flex min-h-0 flex-1">
      <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-3 sm:p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-xs uppercase tracking-widest text-text-muted">Meeting</p>
            <h1 className="truncate font-mono text-lg font-semibold">{roomId}</h1>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-sm text-text-muted">
            {isHost && (
              <span className="flex items-center gap-1 rounded-full bg-accent/15 px-2 py-0.5 text-xs font-medium text-accent">
                <CrownIcon width={12} height={12} />
                You're the host
              </span>
            )}
            {rtc.settings.locked && (
              <span className="flex items-center gap-1 rounded-full bg-surface-overlay px-2 py-0.5 text-xs" data-testid="locked-badge">
                <LockIcon width={12} height={12} />
                Locked
              </span>
            )}
            <p role="status">
              {status === "joining" ? "Joining…" : participants.length ? "Connected" : "You're the only one here"}
            </p>
          </div>
        </div>

        {presenting && (
          <div
            role="status"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-accent/40 bg-accent/10 px-3 py-2 text-sm"
          >
            <span className="flex items-center gap-2">
              <ScreenShareIcon width={16} height={16} className="text-accent" />
              {selfPresenting ? "You're presenting to everyone" : `${presenterName} is presenting`}
            </span>
            {selfPresenting && (
              <button
                onClick={screen.stop}
                className="rounded-md bg-accent px-3 py-1 font-medium text-surface transition hover:bg-accent-hover"
              >
                Stop presenting
              </button>
            )}
          </div>
        )}

        {rtc.mediaError && (
          <div role="alert" data-testid="media-error" className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm">
            {rtc.mediaError}
          </div>
        )}

        {!rtc.serverConnected && status !== "joining" && (
          <div role="status" data-testid="server-reconnecting" className="flex items-center gap-2 rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-sm">
            <span className="h-4 w-4 animate-spin rounded-full border-2 border-amber-400/30 border-t-amber-400" aria-hidden />
            Lost touch with the server. Reconnecting…
          </div>
        )}

        {banner && (
          <div role="status" className="flex items-center justify-between gap-2 rounded-lg border border-border bg-surface-overlay px-3 py-2 text-sm">
            {banner}
            <button onClick={() => setBanner(null)} aria-label="Dismiss" className="text-text-muted hover:text-text">
              <CloseIcon width={16} height={16} />
            </button>
          </div>
        )}

        {screen.error && (
          <div role="alert" className="flex items-center justify-between gap-2 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm">
            {screen.error}
            <button onClick={screen.clearError} aria-label="Dismiss" className="text-text-muted hover:text-text">
              <CloseIcon width={16} height={16} />
            </button>
          </div>
        )}

        {presenting ? (
          <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row">
            <VideoTile
              stream={spotlightStream}
              label={selfPresenting ? "Your screen" : `${presenterName}'s screen`}
              muted
              fit="contain"
              placeholder="Waiting for the screen…"
              className="min-h-48 flex-1"
            />
            <div className="flex gap-3 overflow-x-auto pb-1 lg:w-64 lg:flex-col lg:overflow-y-auto lg:overflow-x-visible lg:pb-0">
              {tiles}
            </div>
          </div>
        ) : (
          <div className="grid min-h-0 flex-1 content-center gap-4 overflow-y-auto md:grid-cols-2">
            {tiles}
            {participants.length === 0 && (
              <div className="flex aspect-video flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-surface-raised/50 text-text-muted">
                <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
                Waiting for others...
              </div>
            )}
          </div>
        )}

        <MediaErrors media={media} className="mx-auto w-full max-w-2xl" />

        <div className="flex flex-wrap items-center justify-center gap-2 sm:gap-3">
          <ToggleButton kind="audio" on={media.audioEnabled} onClick={media.toggleAudio} disabled={!media.audioTrack} withLabel />
          <ToggleButton kind="video" on={media.videoEnabled} onClick={media.toggleVideo} withLabel />
          {canShareScreen() && (
            <ControlButton
              onClick={selfPresenting ? screen.stop : () => void screen.start()}
              disabled={someoneElsePresenting || screen.starting || status !== "in-room"}
              pressed={selfPresenting}
              title={someoneElsePresenting ? `${presenterName} is presenting` : undefined}
              icon={<ScreenShareIcon />}
              label={selfPresenting ? "Stop presenting" : "Present"}
            />
          )}
          <ControlButton
            onClick={() => rtc.setHandRaised(handRaisedAt === null)}
            disabled={status !== "in-room"}
            pressed={handRaisedAt !== null}
            icon={<HandIcon />}
            label={handRaisedAt !== null ? "Lower hand" : "Raise hand"}
          />
          <ControlButton
            onClick={() => togglePanel("chat")}
            pressed={panel === "chat"}
            icon={<ChatIcon />}
            label="Chat"
            badge={chat.unread}
          />
          <ControlButton
            onClick={() => togglePanel("people")}
            pressed={panel === "people"}
            icon={<PeopleIcon />}
            label="People"
            count={participants.length + 1}
            badge={isHost ? rtc.waiting.length : 0}
            badgeLabel="waiting"
          />
          <ControlButton onClick={() => setSettingsOpen(true)} icon={<SettingsIcon />} label="Settings" />
          <button
            onClick={handleLeave}
            className="rounded-full bg-danger px-5 py-2.5 text-sm font-medium text-white transition hover:bg-danger/85"
          >
            Leave
          </button>
        </div>
      </section>

      <SidePanel open={panel === "chat"} title="Chat" onClose={() => setPanel(null)}>
        <ChatPanel chat={chat} selfId={selfId} active={panel === "chat"} />
      </SidePanel>
      <SidePanel open={panel === "people"} title={`People (${rows.length})`} onClose={() => setPanel(null)}>
        <ParticipantsPanel
          rows={rows}
          onMute={isHost ? (id) => void rtc.host.mute(id) : undefined}
          onRemove={isHost ? (id) => void rtc.host.remove(id) : undefined}
        >
          {isHost && (
            <HostControls
              host={{
                ...rtc.host,
                endMeeting: () => {
                  endedByMe.current = true;
                  return rtc.host.endMeeting();
                },
              }}
              settings={rtc.settings}
              waiting={rtc.waiting}
            />
          )}
        </ParticipantsPanel>
      </SidePanel>

      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} media={media} />
    </div>
  );
}

function ControlButton({
  icon,
  label,
  pressed,
  badge = 0,
  badgeLabel = "unread",
  count,
  ...props
}: Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "children"> & {
  icon: React.ReactNode;
  label: string;
  pressed?: boolean;
  /** Red badge (unread messages, people waiting). */
  badge?: number;
  badgeLabel?: string;
  /** Neutral count next to the label. */
  count?: number;
}) {
  return (
    <button
      {...props}
      aria-pressed={pressed}
      // The visible label is hidden on narrow screens, so always name the button.
      aria-label={badge ? `${label} (${badge} ${badgeLabel})` : label}
      title={props.title ?? label}
      className={`relative flex items-center gap-2 rounded-full border px-4 py-2.5 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
        pressed ? "border-accent bg-accent/15 text-accent" : "border-border bg-surface-overlay hover:bg-surface-raised"
      }`}
    >
      {icon}
      <span className="hidden sm:inline">{label}</span>
      {count !== undefined && <span className="text-xs text-text-muted">{count}</span>}
      {badge > 0 && (
        <span
          data-testid={`${label.toLowerCase()}-${badgeLabel}`}
          className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1 text-xs font-semibold text-white"
        >
          {badge > 99 ? "99+" : badge}
        </span>
      )}
    </button>
  );
}

/** Full-page messages for when we can't be (or are no longer) in the meeting. */
const NOTICES: Partial<Record<CallStatus, { title: string; body: string }>> = {
  "room-full": { title: "This meeting is full", body: "Only two people can be in a meeting right now." },
  "invalid-room": { title: "That meeting code doesn't look right", body: "Check the code and try again." },
  "not-found": { title: "Meeting not found", body: "Check the code or ask the host for a new link." },
  locked: { title: "This meeting is locked", body: "The host has locked the meeting, so no one new can join." },
  removed: { title: "You were removed from the meeting", body: "The host removed you from this meeting." },
  denied: { title: "You weren't let in", body: "The host didn't admit you to this meeting." },
  ended: { title: "This meeting has ended", body: "The host ended the meeting for everyone." },
};

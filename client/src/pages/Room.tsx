import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { SettingsIcon } from "../components/Icons";
import MediaErrors from "../components/MediaErrors";
import SettingsDialog from "../components/SettingsDialog";
import ToggleButton from "../components/ToggleButton";
import VideoTile from "../components/VideoTile";
import { useLocalMedia, type LocalMedia } from "../hooks/useLocalMedia";
import { useWebRTC } from "../hooks/useWebRTC";
import { loadDisplayName, saveDisplayName } from "../lib/media";
import { isValidRoomId } from "../lib/roomId";
import Lobby from "./Lobby";

export default function Room() {
  const { id = "" } = useParams<{ id: string }>();

  if (!isValidRoomId(id)) {
    return (
      <Notice title="That meeting code doesn't look right">
        Codes use letters, numbers and dashes, like <span className="font-mono">kfp-twzq-mhd</span>.
      </Notice>
    );
  }

  // Keyed so switching rooms starts fresh.
  return <RoomSession key={id} roomId={id} />;
}

/** Lobby first, then the meeting. Local media lives here so it carries over when you join. */
function RoomSession({ roomId }: { roomId: string }) {
  const media = useLocalMedia();
  const [name, setName] = useState(loadDisplayName);
  const [joined, setJoined] = useState(false);

  const changeName = (value: string) => {
    setName(value);
    saveDisplayName(value.trim());
  };

  if (!joined) {
    return <Lobby roomId={roomId} media={media} name={name} onNameChange={changeName} onJoin={() => setJoined(true)} />;
  }
  return <Meeting roomId={roomId} media={media} name={name.trim()} />;
}

function Meeting({ roomId, media, name }: { roomId: string; media: LocalMedia; name: string }) {
  const navigate = useNavigate();
  const [settingsOpen, setSettingsOpen] = useState(false);

  const micOn = media.audioEnabled && !!media.audioTrack;
  const camOn = media.videoEnabled && !!media.videoTrack;

  const { status, participants, leave } = useWebRTC({
    roomId,
    name,
    audioTrack: media.audioTrack,
    videoTrack: media.videoTrack,
    audioEnabled: micOn,
    videoEnabled: camOn,
  });

  // Turned away: release the camera and mic straight away.
  const { stopAll } = media;
  useEffect(() => {
    if (status === "room-full" || status === "invalid-room") stopAll();
  }, [status, stopAll]);

  const handleLeave = () => {
    leave();
    media.stopAll();
    navigate("/");
  };

  if (status === "room-full") {
    return <Notice title="This meeting is full">Only two people can be in a meeting right now.</Notice>;
  }
  if (status === "invalid-room") {
    return <Notice title="That meeting code doesn't look right">Check the code and try again.</Notice>;
  }

  return (
    <section className="flex flex-1 flex-col gap-4 p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs uppercase tracking-widest text-text-muted">Meeting</p>
          <h1 className="font-mono text-lg font-semibold">{roomId}</h1>
        </div>
        <p className="text-sm text-text-muted" role="status">
          {status === "joining" ? "Joining…" : participants.length ? "Connected" : "You're the only one here"}
        </p>
      </div>

      <div className="grid flex-1 content-center gap-4 md:grid-cols-2">
        <VideoTile
          stream={media.previewStream}
          label={`${name} (You)`}
          muted
          mirrored
          videoOff={!camOn}
          audioOff={!micOn}
        />
        {participants.length > 0 ? (
          participants.map((p) => (
            <VideoTile
              key={p.id}
              stream={p.stream}
              label={p.name}
              videoOff={!p.videoEnabled}
              audioOff={!p.audioEnabled}
              sinkId={media.selected.audioOutputId ?? ""}
              placeholder={p.stream ? undefined : "Connecting…"}
            />
          ))
        ) : (
          <div className="flex aspect-video flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-border bg-surface-raised/50 text-text-muted">
            <span className="h-2 w-2 animate-pulse rounded-full bg-accent" />
            Waiting for others...
          </div>
        )}
      </div>

      <MediaErrors media={media} className="mx-auto w-full max-w-2xl" />

      <div className="flex flex-wrap items-center justify-center gap-3">
        <ToggleButton kind="audio" on={media.audioEnabled} onClick={media.toggleAudio} disabled={!media.audioTrack} withLabel />
        <ToggleButton kind="video" on={media.videoEnabled} onClick={media.toggleVideo} withLabel />
        <button
          onClick={() => setSettingsOpen(true)}
          className="flex items-center gap-2 rounded-full border border-border bg-surface-overlay px-4 py-2.5 text-sm font-medium transition hover:bg-surface-raised"
        >
          <SettingsIcon />
          Settings
        </button>
        <CopyInviteButton />
        <button
          onClick={handleLeave}
          className="rounded-full bg-danger px-5 py-2.5 text-sm font-medium text-white transition hover:bg-danger/85"
        >
          Leave
        </button>
      </div>

      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} media={media} />
    </section>
  );
}

function CopyInviteButton() {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setState("copied");
    } catch {
      setState("failed");
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 2000);
  };

  return (
    <button
      onClick={copy}
      className="rounded-full border border-border bg-surface-overlay px-5 py-2.5 text-sm font-medium transition hover:bg-surface-raised"
    >
      <span aria-live="polite">
        {state === "copied" ? "Link copied!" : state === "failed" ? "Copy failed" : "Copy invite link"}
      </span>
    </button>
  );
}

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="mx-auto flex max-w-md flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
      <h1 className="text-xl font-semibold">{title}</h1>
      <p className="text-text-muted">{children}</p>
      <Link to="/" className="mt-2 text-accent hover:text-accent-hover">
        Back to home
      </Link>
    </section>
  );
}

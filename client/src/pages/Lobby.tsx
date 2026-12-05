import { useId } from "react";
import DeviceSettings from "../components/DeviceSettings";
import MediaErrors from "../components/MediaErrors";
import ToggleButton from "../components/ToggleButton";
import VideoTile from "../components/VideoTile";
import type { LocalMedia } from "../hooks/useLocalMedia";
import { MAX_NAME_LENGTH } from "../lib/media";

interface LobbyProps {
  roomId: string;
  hostName: string;
  /** You created this meeting, so you'll be its host. */
  isHost: boolean;
  media: LocalMedia;
  name: string;
  onNameChange: (name: string) => void;
  onJoin: () => void;
}

/** Pre-join screen: check yourself on camera, pick devices and a name, then join. */
export default function Lobby({ roomId, hostName, isHost, media, name, onNameChange, onJoin }: LobbyProps) {
  const nameId = useId();
  const starting = media.pending.audio || media.pending.video;
  const trimmed = name.trim();
  const canJoin = trimmed.length > 0 && !starting;

  const cameraNote = media.pending.video
    ? "Starting camera…"
    : !media.videoEnabled
      ? "Camera is off"
      : media.errors.video
        ? "Camera unavailable"
        : undefined;

  const micOn = media.audioEnabled && !!media.audioTrack;
  const camOn = media.videoEnabled && !!media.videoTrack;

  return (
    <section className="mx-auto grid w-full max-w-6xl flex-1 items-center gap-8 p-4 sm:p-8 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
      <div className="flex flex-col gap-3">
        <VideoTile
          stream={media.previewStream}
          label={trimmed || "You"}
          muted
          mirrored
          videoOff={!camOn}
          audioOff={!micOn}
          placeholder={cameraNote}
        >
          <div className="absolute inset-x-0 bottom-3 flex justify-center gap-3">
            <ToggleButton kind="audio" on={media.audioEnabled} onClick={media.toggleAudio} disabled={!media.audioTrack} />
            <ToggleButton kind="video" on={media.videoEnabled} onClick={media.toggleVideo} />
          </div>
        </VideoTile>
        <MediaErrors media={media} />
      </div>

      <form
        className="flex flex-col gap-6"
        onSubmit={(e) => {
          e.preventDefault();
          if (canJoin) onJoin();
        }}
      >
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Ready to join?</h1>
          <p className="mt-1 text-sm text-text-muted">
            Meeting <span className="font-mono text-text">{roomId}</span>
          </p>
          <p className="mt-1 text-sm text-text-muted">{isHost ? "You're the host of this meeting." : `Hosted by ${hostName}`}</p>
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor={nameId} className="text-sm text-text-muted">
            Your name
          </label>
          <input
            id={nameId}
            value={name}
            onChange={(e) => onNameChange(e.target.value)}
            maxLength={MAX_NAME_LENGTH}
            placeholder="How others will see you"
            autoComplete="name"
            className="rounded-lg border border-border bg-surface-overlay px-3 py-2 outline-none placeholder:text-text-muted/60 focus:border-accent"
          />
        </div>

        <DeviceSettings media={media} />

        <div className="flex flex-col gap-2">
          <button
            type="submit"
            disabled={!canJoin}
            className="rounded-lg bg-accent px-4 py-3 font-semibold text-surface transition hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            Join now
          </button>
          <p className="text-center text-xs text-text-muted" aria-live="polite">
            {!trimmed
              ? "Enter your name to join."
              : starting
                ? "Getting your camera and mic ready…"
                : `You'll join with your mic ${micOn ? "on" : "off"} and camera ${camOn ? "on" : "off"}.`}
          </p>
        </div>
      </form>
    </section>
  );
}

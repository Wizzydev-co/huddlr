import { useEffect, useRef, useState } from "react";
import type { ConnectionQuality, PeerConnectionState } from "../hooks/useCall";
import { HandIcon, MicOffIcon } from "./Icons";

interface VideoTileProps {
  stream: MediaStream | null;
  /** Name shown in the corner. */
  label: string;
  /** Mute playback (always true for your own video, to avoid echo). */
  muted?: boolean;
  /** Flip horizontally, like a mirror. Used for the self-view. */
  mirrored?: boolean;
  /** Show the avatar instead of the picture (camera turned off). */
  videoOff?: boolean;
  /** Show a muted-mic badge. */
  audioOff?: boolean;
  /** Show a raised-hand badge. */
  handRaised?: boolean;
  /** Highlight the border: this person is talking. */
  speaking?: boolean;
  /** "contain" shows the whole picture (screen shares); "cover" fills the tile (cameras). */
  fit?: "cover" | "contain";
  /** Output device for this tile's audio ("" = system default), where supported. */
  sinkId?: string;
  /** Text over the avatar while there's no picture yet, e.g. "Connecting…". */
  placeholder?: string;
  /** Connection to this participant; "reconnecting" and "failed" cover the tile with a notice. */
  connection?: PeerConnectionState;
  /** Shows signal bars in the corner. */
  quality?: ConnectionQuality | null;
  className?: string;
  children?: React.ReactNode;
}

const QUALITY_LABEL = { good: "Good connection", fair: "Fair connection", poor: "Poor connection" } as const;
const QUALITY_COLOR = { good: "bg-emerald-400", fair: "bg-amber-400", poor: "bg-danger" } as const;

/** Three signal bars, filled by quality, with the numbers in a tooltip. */
function QualityBars({ quality }: { quality: ConnectionQuality }) {
  const filled = quality.level === "good" ? 3 : quality.level === "fair" ? 2 : 1;
  const details = [
    QUALITY_LABEL[quality.level],
    quality.rttMs !== null ? `${quality.rttMs} ms round trip` : null,
    `${quality.lossPercent}% packet loss`,
    quality.relayed ? "via TURN relay" : "direct to the media server",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <span
      data-quality={quality.level}
      title={details}
      className="absolute right-2 top-2 flex h-6 items-end gap-0.5 rounded-md bg-black/60 px-1.5 py-1"
    >
      {[1, 2, 3].map((bar) => (
        <span
          key={bar}
          className={`w-1 rounded-sm ${bar <= filled ? QUALITY_COLOR[quality.level] : "bg-white/25"}`}
          style={{ height: `${bar * 4 + 2}px` }}
        />
      ))}
      <span className="sr-only">{details}</span>
    </span>
  );
}

export default function VideoTile({
  stream,
  label,
  muted = false,
  mirrored = false,
  videoOff = false,
  audioOff = false,
  handRaised = false,
  speaking = false,
  fit = "cover",
  sinkId,
  placeholder,
  connection,
  quality,
  className = "aspect-video",
  children,
}: VideoTileProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  // The browser refused to play this tile with sound until the user taps (autoplay rules).
  const [soundBlocked, setSoundBlocked] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream;
    setSoundBlocked(false);
    if (!stream) return;
    video.muted = muted;
    video.play().catch((err: unknown) => {
      if (muted || (err as DOMException)?.name !== "NotAllowedError" || video.srcObject !== stream) return;
      // Phones and some browsers only allow muted autoplay: show the picture now, sound after a tap.
      video.muted = true;
      video.play().catch(() => {});
      setSoundBlocked(true);
    });
  }, [stream, muted]);

  // Any tap or key press anywhere counts as permission to play sound.
  useEffect(() => {
    if (!soundBlocked) return;
    const unblock = () => {
      const video = videoRef.current;
      if (!video) return;
      video.muted = false;
      video.play().then(() => setSoundBlocked(false), () => { video.muted = true; });
    };
    document.addEventListener("pointerdown", unblock, true);
    document.addEventListener("keydown", unblock, true);
    return () => {
      document.removeEventListener("pointerdown", unblock, true);
      document.removeEventListener("keydown", unblock, true);
    };
  }, [soundBlocked]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || sinkId === undefined || !("setSinkId" in video)) return;
    video.setSinkId(sinkId).catch((err) => console.warn("[media] setSinkId failed", err));
  }, [sinkId]);

  const hasVideo = !!stream?.getVideoTracks().length && !videoOff;

  return (
    <div
      data-tile={label}
      data-speaking={speaking || undefined}
      data-connection={connection}
      className={`relative overflow-hidden rounded-xl border bg-surface-raised transition-[border-color,box-shadow] duration-200 ${
        speaking ? "border-accent shadow-[0_0_0_2px_var(--color-accent)]" : "border-border"
      } ${className}`}
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={muted}
        className={`h-full w-full ${fit === "contain" ? "bg-black object-contain" : "object-cover"} ${
          mirrored ? "-scale-x-100" : ""
        } ${hasVideo ? "" : "invisible"}`}
      />
      {soundBlocked && (
        <button
          type="button"
          data-testid="tap-for-sound"
          className="absolute right-2 top-2 z-10 rounded-md bg-accent px-2.5 py-1.5 text-xs font-semibold text-surface shadow hover:bg-accent-hover"
        >
          Tap to turn on sound
        </button>
      )}
      {!hasVideo && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-surface-overlay text-2xl font-semibold text-text-muted">
            {label.trim().charAt(0).toUpperCase() || "?"}
          </span>
          {placeholder && <span className="text-sm text-text-muted">{placeholder}</span>}
        </div>
      )}
      {handRaised && (
        <span className="absolute left-2 top-2 flex items-center gap-1 rounded-md bg-amber-400 px-1.5 py-1 text-surface">
          <HandIcon width={14} height={14} />
          <span className="sr-only">Hand raised</span>
        </span>
      )}
      <span className="absolute bottom-2 left-2 flex max-w-[80%] items-center gap-1.5 rounded-md bg-black/60 px-2 py-0.5 text-xs">
        {audioOff && (
          <>
            <MicOffIcon width={12} height={12} className="shrink-0 text-danger" />
            <span className="sr-only">Muted:</span>
          </>
        )}
        <span className="truncate">{label}</span>
      </span>
      {quality && connection === "connected" && <QualityBars quality={quality} />}
      {(connection === "reconnecting" || connection === "failed") && (
        <div role="status" className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/60 text-sm">
          {connection === "reconnecting" ? (
            <>
              <span className="h-6 w-6 animate-spin rounded-full border-2 border-white/30 border-t-white" aria-hidden />
              Reconnecting…
            </>
          ) : (
            <>Connection lost</>
          )}
        </div>
      )}
      {children}
    </div>
  );
}

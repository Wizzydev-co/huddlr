import { useEffect, useRef } from "react";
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
  className?: string;
  children?: React.ReactNode;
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
  className = "aspect-video",
  children,
}: VideoTileProps) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream;
    if (stream) video.play().catch(() => {}); // autoplay may be deferred until a user gesture
  }, [stream]);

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
      {children}
    </div>
  );
}

import { useEffect, useRef } from "react";
import { MicOffIcon } from "./Icons";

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
  /** Output device for this tile's audio ("" = system default), where supported. */
  sinkId?: string;
  /** Text over the avatar while there's no picture yet, e.g. "Connecting…". */
  placeholder?: string;
  children?: React.ReactNode;
}

export default function VideoTile({
  stream,
  label,
  muted = false,
  mirrored = false,
  videoOff = false,
  audioOff = false,
  sinkId,
  placeholder,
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
    <div className="relative aspect-video overflow-hidden rounded-xl border border-border bg-surface-raised">
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={muted}
        className={`h-full w-full object-cover ${mirrored ? "-scale-x-100" : ""} ${hasVideo ? "" : "invisible"}`}
      />
      {!hasVideo && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-surface-overlay text-2xl font-semibold text-text-muted">
            {label.trim().charAt(0).toUpperCase() || "?"}
          </span>
          {placeholder && <span className="text-sm text-text-muted">{placeholder}</span>}
        </div>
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

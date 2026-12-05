import { useCallback, useEffect, useRef, useState } from "react";
import type { ShareResult } from "../lib/signaling";

export const canShareScreen = () => typeof navigator !== "undefined" && !!navigator.mediaDevices?.getDisplayMedia;

interface Options {
  /** The screen track, held by the caller so it can be handed to the peer connections. */
  track: MediaStreamTrack | null;
  setTrack: (track: MediaStreamTrack | null) => void;
  selfId: string | null;
  /** Current sharer according to the server. */
  sharerId: string | null;
  requestShare: () => Promise<ShareResult>;
  releaseShare: () => void;
}

export interface ScreenShare {
  /** Waiting on the browser's picker or the server. */
  starting: boolean;
  error: string | null;
  clearError: () => void;
  start: () => Promise<void>;
  stop: () => void;
}

/** Captures the screen with getDisplayMedia and holds the room's single share slot while sharing. */
export function useScreenShare({ track, setTrack, selfId, sharerId, requestShare, releaseShare }: Options): ScreenShare {
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trackRef = useRef<MediaStreamTrack | null>(track);
  const startingRef = useRef(false);

  const endLocal = useCallback(() => {
    const t = trackRef.current;
    if (!t) return false;
    trackRef.current = null;
    t.onended = null;
    t.stop();
    setTrack(null);
    return true;
  }, [setTrack]);

  const stop = useCallback(() => {
    if (endLocal()) releaseShare();
  }, [endLocal, releaseShare]);

  const start = useCallback(async () => {
    if (trackRef.current || startingRef.current) return;
    if (!canShareScreen()) {
      setError("This browser can't share its screen.");
      return;
    }
    startingRef.current = true;
    setStarting(true);
    setError(null);
    try {
      // Must run straight from the click: browsers only open the picker on a user gesture.
      let stream: MediaStream;
      try {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false });
      } catch (err) {
        const name = (err as { name?: string })?.name;
        // Closing the picker is a normal choice, not an error.
        if (name !== "NotAllowedError" && name !== "AbortError") setError("Couldn't start screen sharing.");
        return;
      }
      const t = stream.getVideoTracks()[0];
      if (!t) return;
      t.contentHint = "detail"; // favour sharp text over smooth motion

      const result = await requestShare();
      if (!result.ok) {
        t.stop();
        setError(result.sharerName ? `${result.sharerName} is already sharing their screen.` : "Couldn't start sharing.");
        return;
      }
      trackRef.current = t;
      // Fires when the browser's own "Stop sharing" button is used, or the shared window closes.
      t.onended = () => stop();
      setTrack(t);
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  }, [requestShare, stop, setTrack]);

  // The server is the authority: if it no longer lists us as the sharer (e.g. after a reconnect), stop.
  useEffect(() => {
    if (trackRef.current && selfId && sharerId !== selfId) endLocal();
  }, [selfId, sharerId, endLocal]);

  // Stop capturing when the meeting unmounts. (Leaving the room releases the slot on the server.)
  useEffect(() => () => void endLocal(), [endLocal]);

  return { starting, error, clearError: () => setError(null), start, stop };
}

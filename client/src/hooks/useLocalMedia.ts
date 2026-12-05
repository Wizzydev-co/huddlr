import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  canUseMedia,
  classifyMediaError,
  constraintsFor,
  loadDevicePrefs,
  saveDevicePrefs,
  type DevicePrefs,
  type MediaErrorKind,
  type MediaKind,
} from "../lib/media";
import { useMediaDevices, type MediaDeviceLists } from "./useMediaDevices";

type PerKind<T> = Record<MediaKind, T>;
export type DeviceKind = "audioinput" | "videoinput" | "audiooutput";

export interface LocalMedia {
  /** Current mic track (kept while muted; `enabled` reflects mute). */
  audioTrack: MediaStreamTrack | null;
  /** Current camera track; null while the camera is off, so the camera light goes out. */
  videoTrack: MediaStreamTrack | null;
  /** Camera-only stream for the self-view. */
  previewStream: MediaStream | null;
  audioEnabled: boolean;
  videoEnabled: boolean;
  errors: PerKind<MediaErrorKind | null>;
  /** True while a getUserMedia request for that kind is in flight. */
  pending: PerKind<boolean>;
  devices: MediaDeviceLists;
  /** Selected device ids (remembered in localStorage). */
  selected: DevicePrefs;
  selectDevice: (kind: DeviceKind, deviceId: string) => void;
  toggleAudio: () => void;
  /** Turn the mic off (e.g. the host muted us). You can unmute with toggleAudio. */
  muteAudio: () => void;
  toggleVideo: () => void;
  /** Retry the given kind, or every kind that currently has an error. */
  retry: (kind?: MediaKind) => void;
  /** Stop every track and cancel pending requests. */
  stopAll: () => void;
}

const both = <T,>(value: T): PerKind<T> => ({ audio: value, video: value });
const prefKey = (kind: MediaKind) => (kind === "audio" ? "audioInputId" : "videoInputId");
const firstTrack = (stream: MediaStream, kind: MediaKind) =>
  (kind === "audio" ? stream.getAudioTracks() : stream.getVideoTracks())[0] ?? null;

/**
 * Owns the local camera and mic: acquiring them, switching devices, mute and
 * camera-off, recovering from unplugged devices, and classifying errors.
 * Lives above the lobby and the meeting so the same tracks carry through.
 */
export function useLocalMedia(): LocalMedia {
  const devices = useMediaDevices();

  const [prefs, setPrefs] = useState<DevicePrefs>(loadDevicePrefs);
  const prefsRef = useRef(prefs);
  const updatePrefs = useCallback((patch: DevicePrefs) => {
    prefsRef.current = { ...prefsRef.current, ...patch };
    saveDevicePrefs(prefsRef.current);
    setPrefs(prefsRef.current);
  }, []);

  const [tracks, setTracks] = useState<PerKind<MediaStreamTrack | null>>(both(null));
  const tracksRef = useRef(tracks);
  const [errors, setErrors] = useState<PerKind<MediaErrorKind | null>>(both(null));
  const [pending, setPending] = useState<PerKind<boolean>>(both(false));
  const [audioEnabled, setAudioEnabled] = useState(true);
  const [videoEnabled, setVideoEnabled] = useState(true);
  const enabledRef = useRef<PerKind<boolean>>(both(true));
  /** Bumped on every request so late results from an older request are discarded. */
  const requestIds = useRef<PerKind<number>>(both(0));

  const setTrack = useCallback((kind: MediaKind, track: MediaStreamTrack | null) => {
    const old = tracksRef.current[kind];
    if (old && old !== track) {
      old.onended = null;
      old.stop();
    }
    tracksRef.current = { ...tracksRef.current, [kind]: track };
    setTracks(tracksRef.current);
  }, []);

  // Declared through a ref so acquire() and the "ended" handler can call each other.
  const acquireRef = useRef<(kinds: MediaKind[], exact?: boolean) => Promise<void>>(async () => {});

  const acquire = useCallback(
    async (requested: MediaKind[], exact = false) => {
      // The camera is only opened while it's switched on.
      const kinds = requested.filter((k) => enabledRef.current[k] || k === "audio");
      if (!kinds.length) return;
      if (!canUseMedia()) {
        setErrors((e) => ({ ...e, ...Object.fromEntries(kinds.map((k) => [k, "unsupported"])) }));
        return;
      }

      const ids = {} as PerKind<number>;
      for (const k of kinds) ids[k] = ++requestIds.current[k];
      setPending((p) => ({ ...p, ...Object.fromEntries(kinds.map((k) => [k, true])) }));

      const request = (ks: MediaKind[]) =>
        navigator.mediaDevices.getUserMedia(
          Object.fromEntries(ks.map((k) => [k, constraintsFor(k, prefsRef.current[prefKey(k)], exact)])),
        );

      const results: Partial<PerKind<MediaStreamTrack | MediaErrorKind>> = {};
      try {
        const stream = await request(kinds);
        for (const k of kinds) results[k] = firstTrack(stream, k) ?? "not-found";
      } catch (err) {
        const error = classifyMediaError(err);
        if (kinds.length > 1 && error !== "denied") {
          // Find out which device is the problem so the other one still works.
          for (const k of kinds) {
            try {
              results[k] = firstTrack(await request([k]), k) ?? "not-found";
            } catch (e) {
              results[k] = classifyMediaError(e);
            }
          }
        } else if (kinds.length === 1 && error === "in-use" && tracksRef.current[kinds[0]]) {
          // Some drivers can't open a second camera/mic while one is open. Release ours and try once more.
          const k = kinds[0];
          setTrack(k, null);
          try {
            results[k] = firstTrack(await request([k]), k) ?? "not-found";
          } catch (e) {
            results[k] = classifyMediaError(e);
          }
        } else {
          for (const k of kinds) results[k] = error;
        }
      }

      for (const k of kinds) {
        const result = results[k] ?? "unknown";
        const stale = ids[k] !== requestIds.current[k] || (k === "video" && !enabledRef.current.video);
        if (result instanceof MediaStreamTrack) {
          if (stale) {
            result.stop();
            continue;
          }
          result.enabled = enabledRef.current[k];
          result.onended = () => {
            // Device unplugged or revoked: fall back to whatever is available now.
            if (tracksRef.current[k] !== result) return;
            console.warn(`[media] ${k} track ended; switching to another device`);
            setTrack(k, null);
            void acquireRef.current([k]);
          };
          setTrack(k, result);
          const actualId = result.getSettings().deviceId;
          if (actualId) updatePrefs({ [prefKey(k)]: actualId });
          setErrors((e) => ({ ...e, [k]: null }));
        } else if (!stale) {
          console.warn(`[media] ${k} failed: ${result}`);
          setErrors((e) => ({ ...e, [k]: result }));
        }
        if (!stale) setPending((p) => ({ ...p, [k]: false }));
      }
      // Labels only show up once permission is granted.
      void devices.refresh();
    },
    [devices.refresh, setTrack, updatePrefs],
  );
  acquireRef.current = acquire;

  // Open camera + mic on mount; release them on unmount.
  useEffect(() => {
    void acquireRef.current(["audio", "video"]);
    return () => {
      requestIds.current.audio++;
      requestIds.current.video++;
      for (const k of ["audio", "video"] as const) {
        const t = tracksRef.current[k];
        if (t) {
          t.onended = null;
          t.stop();
        }
      }
      tracksRef.current = both(null);
    };
  }, []);

  // A device was plugged in: recover any kind that failed because nothing was connected.
  // Only react to the count going up, so a failure can't trigger an endless retry loop.
  const { cameras, microphones } = devices;
  const deviceCounts = useRef<PerKind<number>>(both(0));
  useEffect(() => {
    const counts: PerKind<number> = { audio: microphones.length, video: cameras.length };
    const plugged = (k: MediaKind) => counts[k] > deviceCounts.current[k];
    const recover = (["audio", "video"] as const).filter((k) => errors[k] === "not-found" && plugged(k) && !pending[k]);
    deviceCounts.current = counts;
    if (recover.length) void acquireRef.current(recover);
  }, [cameras.length, microphones.length, errors, pending]);

  const selectDevice = useCallback(
    (kind: DeviceKind, deviceId: string) => {
      if (kind === "audiooutput") {
        updatePrefs({ audioOutputId: deviceId });
        return;
      }
      const k: MediaKind = kind === "audioinput" ? "audio" : "video";
      updatePrefs({ [prefKey(k)]: deviceId });
      void acquireRef.current([k], true);
    },
    [updatePrefs],
  );

  const toggleAudio = useCallback(() => {
    const enabled = !enabledRef.current.audio;
    enabledRef.current.audio = enabled;
    if (tracksRef.current.audio) tracksRef.current.audio.enabled = enabled;
    setAudioEnabled(enabled);
  }, []);

  const muteAudio = useCallback(() => {
    enabledRef.current.audio = false;
    if (tracksRef.current.audio) tracksRef.current.audio.enabled = false;
    setAudioEnabled(false);
  }, []);

  const toggleVideo = useCallback(() => {
    const enabled = !enabledRef.current.video;
    enabledRef.current.video = enabled;
    setVideoEnabled(enabled);
    if (enabled) {
      void acquireRef.current(["video"]);
    } else {
      requestIds.current.video++; // cancel any request in flight
      setTrack("video", null);
      setPending((p) => ({ ...p, video: false }));
      setErrors((e) => ({ ...e, video: null }));
    }
  }, [setTrack]);

  const retry = useCallback(
    (kind?: MediaKind) => {
      const kinds = kind ? [kind] : (["audio", "video"] as const).filter((k) => errors[k]);
      if (kinds.length) void acquireRef.current([...kinds]);
    },
    [errors],
  );

  const stopAll = useCallback(() => {
    requestIds.current.audio++;
    requestIds.current.video++;
    setTrack("audio", null);
    setTrack("video", null);
    setPending(both(false));
  }, [setTrack]);

  const previewStream = useMemo(() => (tracks.video ? new MediaStream([tracks.video]) : null), [tracks.video]);

  // Don't point audio at a speaker that has since been unplugged.
  const { speakers } = devices;
  const selected = useMemo<DevicePrefs>(
    () => ({
      ...prefs,
      audioOutputId: speakers.some((s) => s.deviceId === prefs.audioOutputId) ? prefs.audioOutputId : undefined,
    }),
    [prefs, speakers],
  );

  return {
    audioTrack: tracks.audio,
    videoTrack: tracks.video,
    previewStream,
    audioEnabled,
    videoEnabled,
    errors,
    pending,
    devices,
    selected,
    selectDevice,
    toggleAudio,
    muteAudio,
    toggleVideo,
    retry,
    stopAll,
  };
}

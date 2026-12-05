export type MediaKind = "audio" | "video";

export type MediaErrorKind = "denied" | "not-found" | "in-use" | "unsupported" | "unknown";

export const canUseMedia = () => typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia;

export const supportsSpeakerSelection = () =>
  typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype;

export function classifyMediaError(err: unknown): MediaErrorKind {
  if (!canUseMedia()) return "unsupported";
  if (err instanceof DOMException || (err && typeof err === "object" && "name" in err)) {
    switch ((err as { name: string }).name) {
      case "NotAllowedError":
      case "PermissionDeniedError":
      case "SecurityError":
        return "denied";
      case "NotFoundError":
      case "DevicesNotFoundError":
      case "OverconstrainedError":
        return "not-found";
      case "NotReadableError":
      case "TrackStartError":
      case "AbortError":
        return "in-use";
    }
  }
  return "unknown";
}

const DEVICE_NAME: Record<MediaKind, string> = { audio: "microphone", video: "camera" };

/** One message for one or both kinds, e.g. "Camera and microphone access is blocked…". */
export function describeMediaError(error: MediaErrorKind, kinds: MediaKind[]): string {
  const what = kinds.map((k) => DEVICE_NAME[k]).join(" and ");
  const What = what.charAt(0).toUpperCase() + what.slice(1);
  const plural = kinds.length > 1;
  switch (error) {
    case "denied":
      return `${What} access is blocked. Click the camera icon in the address bar, allow access, then try again.`;
    case "not-found":
      return `No ${what} found. Plug one in and it will be picked up automatically.`;
    case "in-use":
      return `Your ${what} ${plural ? "are" : "is"} being used by another app. Close that app, then try again.`;
    case "unsupported":
      return "This browser can't use a camera or mic here. Open the app on https or localhost.";
    default:
      return `Couldn't start your ${what}.`;
  }
}

export function constraintsFor(kind: MediaKind, deviceId: string | undefined, exact: boolean): MediaTrackConstraints {
  const device = deviceId ? { deviceId: exact ? { exact: deviceId } : { ideal: deviceId } } : {};
  return kind === "audio"
    ? { ...device, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    : { ...device, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
}

// ---------- persisted preferences ----------

export interface DevicePrefs {
  audioInputId?: string;
  videoInputId?: string;
  audioOutputId?: string;
}

const PREFS_KEY = "huddlr:devices";
const NAME_KEY = "huddlr:displayName";

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export const loadDevicePrefs = (): DevicePrefs => readJson<DevicePrefs>(PREFS_KEY, {});
export function saveDevicePrefs(prefs: DevicePrefs) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* storage full or disabled: not worth failing over */
  }
}

export function loadDisplayName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}
export function saveDisplayName(name: string) {
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    /* ignore */
  }
}

export const MAX_NAME_LENGTH = 40;

// ---------- speaker test ----------

let testToneUrl: string | null = null;

/** A short two-note chime as a WAV object URL, so it can be routed to any speaker via setSinkId. */
export function getTestToneUrl(): string {
  if (testToneUrl) return testToneUrl;
  const rate = 44100;
  const notes = [660, 880];
  const noteLen = Math.floor(rate * 0.25);
  const samples = new Int16Array(noteLen * notes.length);
  notes.forEach((freq, n) => {
    for (let i = 0; i < noteLen; i++) {
      const envelope = Math.min(1, i / 400) * Math.min(1, (noteLen - i) / 4000);
      samples[n * noteLen + i] = Math.sin((2 * Math.PI * freq * i) / rate) * envelope * 0.4 * 0x7fff;
    }
  });
  const buffer = new ArrayBuffer(44 + samples.byteLength);
  const view = new DataView(buffer);
  const write = (offset: number, text: string) => [...text].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)));
  write(0, "RIFF");
  view.setUint32(4, 36 + samples.byteLength, true);
  write(8, "WAVE");
  write(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  write(36, "data");
  view.setUint32(40, samples.byteLength, true);
  new Int16Array(buffer, 44).set(samples);
  testToneUrl = URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
  return testToneUrl;
}

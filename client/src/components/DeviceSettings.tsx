import { useEffect, useId, useRef, useState } from "react";
import type { DeviceKind, LocalMedia } from "../hooks/useLocalMedia";
import { getTestToneUrl, supportsSpeakerSelection } from "../lib/media";
import { CameraIcon, MicIcon, SpeakerIcon } from "./Icons";
import MediaErrors from "./MediaErrors";
import MicLevelMeter from "./MicLevelMeter";

const FALLBACK_LABEL: Record<DeviceKind, string> = {
  videoinput: "Camera",
  audioinput: "Microphone",
  audiooutput: "Speaker",
};

function DeviceSelect({
  kind,
  label,
  icon,
  devices,
  value,
  onChange,
  disabled,
}: {
  kind: DeviceKind;
  label: string;
  icon: React.ReactNode;
  devices: MediaDeviceInfo[];
  value: string | undefined;
  onChange: (id: string) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const hasValue = !!value && devices.some((d) => d.deviceId === value);
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="flex items-center gap-2 text-sm text-text-muted">
        {icon}
        {label}
      </label>
      <select
        id={id}
        data-device-kind={kind}
        value={hasValue ? value : ""}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled || devices.length === 0}
        className="w-full truncate rounded-lg border border-border bg-surface-overlay px-3 py-2 text-sm outline-none focus:border-accent disabled:opacity-50"
      >
        {!hasValue && (
          <option value="" disabled>
            {devices.length ? "Choose…" : `No ${label.toLowerCase()} found`}
          </option>
        )}
        {devices.map((d, i) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label || `${FALLBACK_LABEL[kind]} ${i + 1}`}
          </option>
        ))}
      </select>
    </div>
  );
}

function SpeakerTest({ sinkId }: { sinkId: string | undefined }) {
  const [playing, setPlaying] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => () => audioRef.current?.pause(), []);

  const play = async () => {
    audioRef.current?.pause();
    const audio = new Audio(getTestToneUrl());
    audioRef.current = audio;
    try {
      if (sinkId && "setSinkId" in audio) await audio.setSinkId(sinkId);
      setPlaying(true);
      audio.onended = () => setPlaying(false);
      await audio.play();
    } catch (err) {
      console.warn("[media] test sound failed", err);
      setPlaying(false);
    }
  };

  return (
    <button
      type="button"
      onClick={play}
      className="self-start rounded-md border border-border px-3 py-1 text-sm transition hover:bg-surface-overlay"
    >
      {playing ? "Playing…" : "Play test sound"}
    </button>
  );
}

/** Camera, mic and speaker pickers with a live mic meter. Shared by the lobby and the in-call settings. */
export default function DeviceSettings({ media }: { media: LocalMedia }) {
  const { devices, selected } = media;
  const speakerPicker = supportsSpeakerSelection() && devices.speakers.length > 0;

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <DeviceSelect
          kind="videoinput"
          label="Camera"
          icon={<CameraIcon width={16} height={16} />}
          devices={devices.cameras}
          value={selected.videoInputId}
          onChange={(id) => media.selectDevice("videoinput", id)}
        />
        {!media.videoEnabled && (
          <p className="text-xs text-text-muted">Your camera is off. The one you pick is used when you turn it on.</p>
        )}
        <MediaErrors media={media} kinds={["video"]} />
      </div>

      <div className="flex flex-col gap-2">
        <DeviceSelect
          kind="audioinput"
          label="Microphone"
          icon={<MicIcon width={16} height={16} />}
          devices={devices.microphones}
          value={selected.audioInputId}
          onChange={(id) => media.selectDevice("audioinput", id)}
        />
        <MicLevelMeter track={media.audioTrack} className="mt-1" />
        {!media.audioEnabled && media.audioTrack && (
          <p className="text-xs text-text-muted">You're muted, so the meter stays flat.</p>
        )}
        <MediaErrors media={media} kinds={["audio"]} />
      </div>

      <div className="flex flex-col gap-2">
        {speakerPicker ? (
          <DeviceSelect
            kind="audiooutput"
            label="Speaker"
            icon={<SpeakerIcon width={16} height={16} />}
            devices={devices.speakers}
            value={selected.audioOutputId ?? devices.speakers[0]?.deviceId}
            onChange={(id) => media.selectDevice("audiooutput", id)}
          />
        ) : (
          <p className="flex items-center gap-2 text-sm text-text-muted">
            <SpeakerIcon width={16} height={16} />
            Sound plays through your system's default speaker.
          </p>
        )}
        <SpeakerTest sinkId={selected.audioOutputId} />
      </div>
    </div>
  );
}

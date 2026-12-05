import { CameraIcon, CameraOffIcon, MicIcon, MicOffIcon } from "./Icons";

/** Round mic/camera toggle. Red when the device is off. */
export default function ToggleButton({
  kind,
  on,
  onClick,
  disabled,
  withLabel = false,
}: {
  kind: "audio" | "video";
  on: boolean;
  onClick: () => void;
  disabled?: boolean;
  withLabel?: boolean;
}) {
  const Icon = kind === "audio" ? (on ? MicIcon : MicOffIcon) : on ? CameraIcon : CameraOffIcon;
  const label = kind === "audio" ? (on ? "Mute" : "Unmute") : on ? "Stop video" : "Start video";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className={`flex items-center gap-2 rounded-full border text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-40 ${
        withLabel ? "px-4 py-2.5" : "p-3"
      } ${
        on
          ? "border-border bg-surface-overlay/90 hover:bg-surface-raised"
          : "border-danger bg-danger text-white hover:bg-danger/85"
      }`}
    >
      <Icon />
      {withLabel && <span>{label}</span>}
    </button>
  );
}

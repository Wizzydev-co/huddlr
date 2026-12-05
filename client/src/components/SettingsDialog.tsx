import { useEffect, useRef } from "react";
import type { LocalMedia } from "../hooks/useLocalMedia";
import DeviceSettings from "./DeviceSettings";
import { CloseIcon } from "./Icons";

/** In-call device settings. Uses <dialog> for focus trapping and Esc-to-close. */
export default function SettingsDialog({
  open,
  onClose,
  media,
}: {
  open: boolean;
  onClose: () => void;
  media: LocalMedia;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      // Clicking the backdrop (the dialog element itself, outside the panel) closes it.
      onClick={(e) => e.target === ref.current && onClose()}
      aria-labelledby="settings-title"
      className="m-auto w-[min(32rem,calc(100vw-2rem))] rounded-2xl border border-border bg-surface-raised p-0 text-text shadow-2xl backdrop:bg-black/60"
    >
      {open && (
        <div className="flex flex-col gap-5 p-6">
          <div className="flex items-center justify-between">
            <h2 id="settings-title" className="text-lg font-semibold">
              Audio and video
            </h2>
            <button
              onClick={onClose}
              aria-label="Close settings"
              className="rounded-full p-1.5 text-text-muted transition hover:bg-surface-overlay hover:text-text"
            >
              <CloseIcon />
            </button>
          </div>
          <DeviceSettings media={media} />
          <p className="text-xs text-text-muted">Changes apply right away without dropping the call.</p>
        </div>
      )}
    </dialog>
  );
}

import type { LocalMedia } from "../hooks/useLocalMedia";
import { describeMediaError, type MediaErrorKind, type MediaKind } from "../lib/media";

/** Explains camera/mic problems in plain words, with a "Try again" button. */
export default function MediaErrors({
  media,
  kinds = ["video", "audio"],
  className = "",
}: {
  media: LocalMedia;
  kinds?: MediaKind[];
  className?: string;
}) {
  const failing = kinds.filter((k) => media.errors[k]);
  if (!failing.length) return null;

  // "Camera and microphone access is blocked" reads better than two separate lines.
  const groups = new Map<MediaErrorKind, MediaKind[]>();
  for (const k of failing) {
    const error = media.errors[k]!;
    groups.set(error, [...(groups.get(error) ?? []), k]);
  }

  return (
    <div role="alert" className={`flex flex-col gap-2 ${className}`}>
      {[...groups].map(([error, ks]) => {
        const busy = ks.some((k) => media.pending[k]);
        return (
          <div
            key={error}
            className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm"
          >
            <p className="min-w-0 flex-1">{describeMediaError(error, ks)}</p>
            {error !== "unsupported" && (
              <button
                onClick={() => (ks.length === 1 ? media.retry(ks[0]) : media.retry())}
                disabled={busy}
                className="shrink-0 rounded-md border border-danger/50 px-3 py-1 font-medium text-danger transition hover:bg-danger/15 disabled:opacity-50"
              >
                {busy ? "Trying…" : "Try again"}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

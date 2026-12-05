import { useEffect, useRef, useState } from "react";
import { CameraIcon, CameraOffIcon, CrownIcon, HandIcon, MicIcon, MicOffIcon, ScreenShareIcon } from "./Icons";

export interface ParticipantRow {
  id: string;
  name: string;
  isSelf: boolean;
  isHost: boolean;
  signedIn: boolean;
  audioEnabled: boolean;
  videoEnabled: boolean;
  handRaisedAt: number | null;
  presenting: boolean;
  speaking: boolean;
}

/** Raised hands first, in the order they went up; then everyone else in join order. */
export function orderParticipants(rows: ParticipantRow[]): ParticipantRow[] {
  const raised = rows.filter((r) => r.handRaisedAt !== null).sort((a, b) => a.handRaisedAt! - b.handRaisedAt!);
  return [...raised, ...rows.filter((r) => r.handRaisedAt === null)];
}

interface ParticipantsPanelProps {
  rows: ParticipantRow[];
  /** Shown above the list (host controls, waiting room). */
  children?: React.ReactNode;
  /** Host-only actions on other participants. Omit for everyone else. */
  onMute?: (id: string) => void;
  onRemove?: (id: string) => void;
}

export default function ParticipantsPanel({ rows, children, onMute, onRemove }: ParticipantsPanelProps) {
  const ordered = orderParticipants(rows);
  const hands = ordered.filter((r) => r.handRaisedAt !== null).length;
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
      <CopyInviteButton />
      {children}
      {hands > 0 && (
        <p className="flex items-center gap-2 text-xs font-medium text-amber-400">
          <HandIcon width={14} height={14} />
          {hands} {hands === 1 ? "hand" : "hands"} raised
        </p>
      )}
      <ul className="flex flex-col gap-1" aria-label="Participants">
        {ordered.map((r, i) => {
          const manage = !r.isSelf && (onMute || onRemove);
          return (
            <li
              key={r.id}
              data-participant={r.name}
              className="flex flex-col gap-2 rounded-lg px-2 py-2 hover:bg-surface-overlay/60"
            >
              <div className="flex items-center gap-3">
                <span
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-overlay font-semibold text-text-muted ${
                    r.speaking ? "ring-2 ring-accent" : ""
                  }`}
                >
                  {r.name.charAt(0).toUpperCase() || "?"}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">
                    {r.name}
                    {r.isSelf && <span className="text-text-muted"> (You)</span>}
                  </p>
                  <p className="flex flex-wrap items-center gap-x-2 text-xs text-text-muted">
                    {r.isHost && (
                      <span className="flex items-center gap-1 text-accent" data-testid="host-badge">
                        <CrownIcon width={12} height={12} />
                        Host
                      </span>
                    )}
                    {!r.signedIn && <span>Guest</span>}
                    {r.handRaisedAt !== null && (
                      <span className="flex items-center gap-1 text-amber-400">
                        <HandIcon width={12} height={12} />
                        Hand raised{hands > 1 ? ` · #${i + 1}` : ""}
                      </span>
                    )}
                    {r.presenting && (
                      <span className="flex items-center gap-1 text-accent">
                        <ScreenShareIcon width={12} height={12} />
                        Presenting
                      </span>
                    )}
                  </p>
                </div>
                <span className={r.audioEnabled ? "text-text-muted" : "text-danger"} title={r.audioEnabled ? "Mic on" : "Muted"}>
                  {r.audioEnabled ? <MicIcon width={16} height={16} /> : <MicOffIcon width={16} height={16} />}
                  <span className="sr-only">{r.audioEnabled ? "Mic on" : "Muted"}</span>
                </span>
                <span className={r.videoEnabled ? "text-text-muted" : "text-danger"} title={r.videoEnabled ? "Camera on" : "Camera off"}>
                  {r.videoEnabled ? <CameraIcon width={16} height={16} /> : <CameraOffIcon width={16} height={16} />}
                  <span className="sr-only">{r.videoEnabled ? "Camera on" : "Camera off"}</span>
                </span>
              </div>
              {manage && (
                <div className="flex justify-end gap-2 pl-12 text-xs">
                  {confirmRemove === r.id ? (
                    <>
                      <span className="mr-auto self-center text-text-muted">Remove {r.name}?</span>
                      <button onClick={() => setConfirmRemove(null)} className="rounded-md border border-border px-2.5 py-1 hover:bg-surface">
                        Cancel
                      </button>
                      <button
                        onClick={() => {
                          setConfirmRemove(null);
                          onRemove?.(r.id);
                        }}
                        className="rounded-md bg-danger px-2.5 py-1 font-medium text-white hover:bg-danger/85"
                      >
                        Remove
                      </button>
                    </>
                  ) : (
                    <>
                      {onMute && (
                        <button
                          onClick={() => onMute(r.id)}
                          disabled={!r.audioEnabled}
                          aria-label={`Mute ${r.name}`}
                          className="rounded-md border border-border px-2.5 py-1 hover:bg-surface disabled:cursor-not-allowed disabled:opacity-40"
                        >
                          {r.audioEnabled ? "Mute" : "Muted"}
                        </button>
                      )}
                      {onRemove && (
                        <button
                          onClick={() => setConfirmRemove(r.id)}
                          aria-label={`Remove ${r.name}`}
                          className="rounded-md border border-danger/50 px-2.5 py-1 text-danger hover:bg-danger/10"
                        >
                          Remove
                        </button>
                      )}
                    </>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function CopyInviteButton() {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setState("copied");
    } catch {
      setState("failed");
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 2000);
  };

  return (
    <button
      onClick={copy}
      className="rounded-lg border border-border bg-surface-overlay px-4 py-2 text-sm font-medium transition hover:bg-surface"
    >
      <span aria-live="polite">
        {state === "copied" ? "Link copied!" : state === "failed" ? "Copy failed" : "Copy invite link"}
      </span>
    </button>
  );
}

import { useState } from "react";
import type { HostActions } from "../hooks/useWebRTC";
import type { HostResult, RoomSettings, WaitingPerson } from "../lib/signaling";

const ERRORS: Record<Exclude<HostResult, { ok: true }>["error"], string> = {
  "not-in-room": "You're not in the meeting any more.",
  "not-host": "Only the host can do that.",
  "invalid-target": "That person isn't here any more.",
  failed: "That didn't work. Try again.",
};

/** The host's section of the People panel: waiting room, lock, end meeting. */
export default function HostControls({
  host,
  settings,
  waiting,
}: {
  host: HostActions;
  settings: RoomSettings;
  waiting: WaitingPerson[];
}) {
  const [error, setError] = useState<string | null>(null);
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const run = async (key: string, action: () => Promise<HostResult>) => {
    setBusy(key);
    const result = await action();
    setBusy(null);
    setError(result.ok ? null : ERRORS[result.error]);
  };

  return (
    <section aria-label="Host controls" className="flex flex-col gap-3 rounded-lg border border-border bg-surface-overlay/40 p-3">
      <h3 className="text-xs font-semibold uppercase tracking-widest text-text-muted">Host controls</h3>

      {waiting.length > 0 && (
        <div className="flex flex-col gap-2" data-testid="waiting-list">
          <div className="flex items-center justify-between">
            <p className="text-sm font-medium text-amber-400" aria-live="polite">
              {waiting.length} waiting to join
            </p>
            {waiting.length > 1 && (
              <button
                onClick={() => run("admit-all", async () => {
                  const results = await Promise.all(waiting.map((w) => host.admit(w.id)));
                  return results.find((r) => !r.ok) ?? { ok: true };
                })}
                className="text-xs text-accent hover:text-accent-hover"
              >
                Admit all
              </button>
            )}
          </div>
          <ul className="flex flex-col gap-1.5">
            {waiting.map((w) => (
              <li key={w.id} data-waiting={w.name} className="flex items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 truncate">
                  {w.name}
                  {!w.signedIn && <span className="text-xs text-text-muted"> · Guest</span>}
                </span>
                <button
                  onClick={() => run(`deny-${w.id}`, () => host.deny(w.id))}
                  disabled={busy !== null}
                  aria-label={`Deny ${w.name}`}
                  className="rounded-md border border-border px-2.5 py-1 text-xs hover:bg-surface disabled:opacity-50"
                >
                  Deny
                </button>
                <button
                  onClick={() => run(`admit-${w.id}`, () => host.admit(w.id))}
                  disabled={busy !== null}
                  aria-label={`Admit ${w.name}`}
                  className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-surface hover:bg-accent-hover disabled:opacity-50"
                >
                  Admit
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <Switch
        label="Lock meeting"
        description="No one new can join."
        checked={settings.locked}
        disabled={busy !== null}
        onChange={(locked) => run("lock", () => host.setLocked(locked))}
      />
      <Switch
        label="Waiting room"
        description="You let each person in."
        checked={settings.waitingRoomEnabled}
        disabled={busy !== null}
        onChange={(enabled) => run("waiting", () => host.setWaitingRoom(enabled))}
      />

      {confirmEnd ? (
        <div className="flex flex-col gap-2 rounded-md border border-danger/40 bg-danger/10 p-2 text-sm">
          <p>End the meeting for everyone? No one will be able to rejoin.</p>
          <div className="flex justify-end gap-2">
            <button onClick={() => setConfirmEnd(false)} className="rounded-md border border-border px-3 py-1 hover:bg-surface">
              Cancel
            </button>
            <button
              onClick={() => run("end", host.endMeeting)}
              disabled={busy !== null}
              className="rounded-md bg-danger px-3 py-1 font-medium text-white hover:bg-danger/85 disabled:opacity-50"
            >
              End for everyone
            </button>
          </div>
        </div>
      ) : (
        <button
          onClick={() => setConfirmEnd(true)}
          className="rounded-md border border-danger/50 px-3 py-1.5 text-sm text-danger hover:bg-danger/10"
        >
          End meeting for everyone
        </button>
      )}

      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </section>
  );
}

function Switch({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <button
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className="flex items-center gap-3 text-left disabled:opacity-60"
    >
      <span className="min-w-0 flex-1">
        <span className="block text-sm">{label}</span>
        <span className="block text-xs text-text-muted">{description}</span>
      </span>
      <span className={`relative h-5 w-9 shrink-0 rounded-full transition ${checked ? "bg-accent" : "bg-border"}`} aria-hidden>
        <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${checked ? "left-4.5" : "left-0.5"}`} />
      </span>
    </button>
  );
}

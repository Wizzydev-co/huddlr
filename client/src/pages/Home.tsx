import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { api, ApiError } from "../lib/api";
import { useAuth } from "../lib/auth";
import { parseRoomInput } from "../lib/roomId";

export default function Home() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [waitingRoom, setWaitingRoom] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const startMeeting = async () => {
    setCreating(true);
    setCreateError(null);
    try {
      const { code } = await api<{ code: string }>("/api/meetings", { method: "POST", body: { waitingRoomEnabled: waitingRoom } });
      navigate(`/room/${code}`);
    } catch (err) {
      setCreateError(err instanceof ApiError ? err.message : "Couldn't create a meeting. Try again.");
      setCreating(false);
    }
  };

  const join = (e: React.FormEvent) => {
    e.preventDefault();
    const roomId = parseRoomInput(code);
    if (!roomId) {
      setError("Enter a meeting code like kfp-twzq-mhd, or paste an invite link.");
      return;
    }
    navigate(`/room/${roomId}`);
  };

  return (
    <section className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-6 px-6">
      <div>
        <h1 className="text-3xl font-bold tracking-tight">Meet face to face, in your browser.</h1>
        <p className="mt-2 text-text-muted">Start a meeting and share the link, or join with a code.</p>
      </div>
      {user === undefined ? (
        <div className="h-11 animate-pulse rounded-lg bg-surface-overlay" aria-hidden />
      ) : user ? (
        <div className="flex flex-col gap-3">
          <button
            onClick={startMeeting}
            disabled={creating}
            className="rounded-lg bg-accent px-4 py-2.5 font-medium text-surface transition hover:bg-accent-hover disabled:cursor-wait disabled:opacity-60"
          >
            {creating ? "Creating…" : "New meeting"}
          </button>
          <label className="flex items-center gap-2 text-sm text-text-muted">
            <input
              type="checkbox"
              checked={waitingRoom}
              onChange={(e) => setWaitingRoom(e.target.checked)}
              className="h-4 w-4 accent-accent"
            />
            Use a waiting room (you let people in)
          </label>
          {createError && (
            <p role="alert" className="text-sm text-danger">
              {createError}
            </p>
          )}
        </div>
      ) : (
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-surface-raised p-4 text-sm">
          <p>
            <Link to="/login" className="font-medium text-accent hover:text-accent-hover">
              Log in
            </Link>{" "}
            or{" "}
            <Link to="/signup" className="font-medium text-accent hover:text-accent-hover">
              create an account
            </Link>{" "}
            to start a meeting.
          </p>
          <p className="text-text-muted">No account needed to join one.</p>
        </div>
      )}
      <div className="flex items-center gap-3 text-xs uppercase tracking-widest text-text-muted">
        <span className="h-px flex-1 bg-border" />
        or
        <span className="h-px flex-1 bg-border" />
      </div>
      <form className="flex flex-col gap-2" onSubmit={join} noValidate>
        <label htmlFor="room-code" className="text-sm text-text-muted">
          Join with code
        </label>
        <div className="flex gap-2">
          <input
            id="room-code"
            value={code}
            onChange={(e) => {
              setCode(e.target.value);
              setError(null);
            }}
            placeholder="kfp-twzq-mhd"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "room-code-error" : undefined}
            className="flex-1 rounded-lg border border-border bg-surface-overlay px-3 py-2 font-mono outline-none placeholder:text-text-muted/60 focus:border-accent"
          />
          <button
            type="submit"
            disabled={!code.trim()}
            className="rounded-lg border border-border px-4 py-2 transition hover:bg-surface-overlay disabled:cursor-not-allowed disabled:opacity-50"
          >
            Join
          </button>
        </div>
        {error && (
          <p id="room-code-error" className="text-sm text-danger">
            {error}
          </p>
        )}
      </form>
    </section>
  );
}

import { useState } from "react";
import { useNavigate } from "react-router";
import { generateRoomId, parseRoomInput } from "../lib/roomId";

export default function Home() {
  const navigate = useNavigate();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);

  const startMeeting = () => navigate(`/room/${generateRoomId()}`);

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
      <button
        onClick={startMeeting}
        className="rounded-lg bg-accent px-4 py-2.5 font-medium text-surface transition hover:bg-accent-hover"
      >
        New meeting
      </button>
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

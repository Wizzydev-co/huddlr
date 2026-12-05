import { useEffect, useState } from "react";
import { useParams } from "react-router";
import Notice from "../components/Notice";
import { useLocalMedia } from "../hooks/useLocalMedia";
import { api, ApiError, type MeetingDetails } from "../lib/api";
import { useAuth } from "../lib/auth";
import { loadDisplayName, saveDisplayName } from "../lib/media";
import { isValidRoomId } from "../lib/roomId";
import Lobby from "./Lobby";
import Meeting from "./Meeting";

type Lookup = { state: "loading" } | { state: "found"; meeting: MeetingDetails } | { state: "not-found" } | { state: "error"; message: string };

export default function Room() {
  const { id = "" } = useParams<{ id: string }>();
  const { user } = useAuth();
  const [lookup, setLookup] = useState<Lookup>({ state: "loading" });
  const [attempt, setAttempt] = useState(0);
  const valid = isValidRoomId(id);
  const userId = user?.id;
  const authReady = user !== undefined;

  // Check the meeting exists (and whether we host it) before asking for the camera.
  useEffect(() => {
    if (!valid || !authReady) return;
    let cancelled = false;
    // Re-checking after logging in or out: keep showing the meeting meanwhile.
    setLookup((prev) => (prev.state === "found" && prev.meeting.code === id.toLowerCase() ? prev : { state: "loading" }));
    api<MeetingDetails>(`/api/meetings/${encodeURIComponent(id.toLowerCase())}`)
      .then((meeting) => !cancelled && setLookup({ state: "found", meeting }))
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 404) setLookup({ state: "not-found" });
        else setLookup({ state: "error", message: err instanceof ApiError ? err.message : "Couldn't load the meeting." });
      });
    return () => {
      cancelled = true;
    };
  }, [id, valid, userId, authReady, attempt]); // userId: re-check whether we host it after logging in or out

  if (!valid) {
    return (
      <Notice title="That meeting code doesn't look right">
        Codes use letters, numbers and dashes, like <span className="font-mono">kfp-twzq-mhd</span>.
      </Notice>
    );
  }
  if (lookup.state === "loading") {
    return (
      <p className="m-auto text-text-muted" role="status">
        Finding the meeting…
      </p>
    );
  }
  if (lookup.state === "not-found") {
    return <Notice title="Meeting not found">Check the code or ask the host for a new link.</Notice>;
  }
  if (lookup.state === "error") {
    return (
      <section className="m-auto flex flex-col items-center gap-3 text-center">
        <p role="alert">{lookup.message}</p>
        <button onClick={() => setAttempt((n) => n + 1)} className="rounded-lg border border-border px-4 py-2 hover:bg-surface-overlay">
          Try again
        </button>
      </section>
    );
  }
  if (lookup.meeting.ended) {
    return <Notice title="This meeting has ended">Ask the host to start a new one.</Notice>;
  }

  // Keyed so switching rooms starts fresh.
  return <RoomSession key={lookup.meeting.code} meeting={lookup.meeting} defaultName={user?.name ?? ""} />;
}

/** Lobby first, then the meeting. Local media lives here so it carries over when you join. */
function RoomSession({ meeting, defaultName }: { meeting: MeetingDetails; defaultName: string }) {
  const media = useLocalMedia();
  const [name, setName] = useState(() => loadDisplayName() || defaultName);
  const [joined, setJoined] = useState(false);

  const changeName = (value: string) => {
    setName(value);
    saveDisplayName(value.trim());
  };

  if (!joined) {
    return (
      <Lobby
        roomId={meeting.code}
        hostName={meeting.hostName}
        isHost={meeting.isHost}
        media={media}
        name={name}
        onNameChange={changeName}
        onJoin={() => setJoined(true)}
      />
    );
  }
  return <Meeting roomId={meeting.code} media={media} name={name.trim()} />;
}

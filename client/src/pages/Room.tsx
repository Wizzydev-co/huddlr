import { useState } from "react";
import { useParams } from "react-router";
import Notice from "../components/Notice";
import { useLocalMedia } from "../hooks/useLocalMedia";
import { loadDisplayName, saveDisplayName } from "../lib/media";
import { isValidRoomId } from "../lib/roomId";
import Lobby from "./Lobby";
import Meeting from "./Meeting";

export default function Room() {
  const { id = "" } = useParams<{ id: string }>();

  if (!isValidRoomId(id)) {
    return (
      <Notice title="That meeting code doesn't look right">
        Codes use letters, numbers and dashes, like <span className="font-mono">kfp-twzq-mhd</span>.
      </Notice>
    );
  }

  // Keyed so switching rooms starts fresh.
  return <RoomSession key={id} roomId={id} />;
}

/** Lobby first, then the meeting. Local media lives here so it carries over when you join. */
function RoomSession({ roomId }: { roomId: string }) {
  const media = useLocalMedia();
  const [name, setName] = useState(loadDisplayName);
  const [joined, setJoined] = useState(false);

  const changeName = (value: string) => {
    setName(value);
    saveDisplayName(value.trim());
  };

  if (!joined) {
    return <Lobby roomId={roomId} media={media} name={name} onNameChange={changeName} onJoin={() => setJoined(true)} />;
  }
  return <Meeting roomId={roomId} media={media} name={name.trim()} />;
}

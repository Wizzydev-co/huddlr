import { useEffect, useState } from "react";
import { Link, Route, Routes } from "react-router";
import { socket } from "./lib/socket";
import Home from "./pages/Home";
import Room from "./pages/Room";

export default function App() {
  const [connected, setConnected] = useState(socket.connected);

  useEffect(() => {
    const onConnect = () => setConnected(true);
    const onDisconnect = () => setConnected(false);
    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.connect();
    return () => {
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.disconnect();
    };
  }, []);

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex items-center justify-between border-b border-border bg-surface-raised px-6 py-3">
        <Link to="/" className="text-lg font-semibold tracking-tight">
          <span className="text-accent">Hudd</span>lr
        </Link>
        <span className="flex items-center gap-2 text-sm text-text-muted">
          <span className={`h-2 w-2 rounded-full ${connected ? "bg-accent" : "bg-danger"}`} />
          {connected ? "Connected" : "Offline"}
        </span>
      </header>
      <main className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/room/:id" element={<Room />} />
        </Routes>
      </main>
    </div>
  );
}

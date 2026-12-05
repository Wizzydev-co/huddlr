import { useEffect, useState } from "react";
import { Link, Route, Routes, useLocation } from "react-router";
import { useAuth } from "./lib/auth";
import { socket } from "./lib/socket";
import AuthPage from "./pages/AuthPage";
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
      <header className="flex items-center justify-between gap-4 border-b border-border bg-surface-raised px-4 py-3 sm:px-6">
        <Link to="/" className="text-lg font-semibold tracking-tight">
          <span className="text-accent">Hudd</span>lr
        </Link>
        <div className="flex items-center gap-4">
          <span className="flex items-center gap-2 text-sm text-text-muted" title={connected ? "Connected" : "Offline"}>
            <span className={`h-2 w-2 rounded-full ${connected ? "bg-accent" : "bg-danger"}`} />
            <span className="hidden sm:inline">{connected ? "Connected" : "Offline"}</span>
          </span>
          <AccountMenu />
        </div>
      </header>
      <main className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/login" element={<AuthPage mode="login" />} />
          <Route path="/signup" element={<AuthPage mode="signup" />} />
          <Route path="/room/:id" element={<Room />} />
        </Routes>
      </main>
    </div>
  );
}

function AccountMenu() {
  const { user, logout } = useAuth();
  const location = useLocation();
  const [error, setError] = useState(false);

  if (user === undefined) return null;
  if (!user) {
    // Come back here after logging in (but not to the auth pages themselves).
    const here = location.pathname.startsWith("/login") || location.pathname.startsWith("/signup") ? "" : location.pathname;
    const next = here && here !== "/" ? `?next=${encodeURIComponent(here)}` : "";
    return (
      <nav className="flex items-center gap-2 text-sm">
        <Link to={`/login${next}`} className="rounded-md px-3 py-1.5 hover:bg-surface-overlay">
          Log in
        </Link>
        <Link to={`/signup${next}`} className="rounded-md bg-accent px-3 py-1.5 font-medium text-surface hover:bg-accent-hover">
          Sign up
        </Link>
      </nav>
    );
  }
  return (
    <div className="flex items-center gap-3 text-sm">
      <span className="flex items-center gap-2" data-testid="account">
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-accent/20 text-xs font-semibold text-accent" aria-hidden>
          {user.name.charAt(0).toUpperCase()}
        </span>
        <span className="hidden max-w-40 truncate sm:inline" title={user.email}>
          {user.name}
        </span>
      </span>
      <button
        onClick={() => logout().then(() => setError(false), () => setError(true))}
        className="rounded-md border border-border px-3 py-1.5 hover:bg-surface-overlay"
        title={error ? "Couldn't log out. Try again." : undefined}
      >
        Log out
      </button>
    </div>
  );
}

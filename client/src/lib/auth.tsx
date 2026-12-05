import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api, type User } from "./api";
import { socket } from "./socket";

interface AuthContextValue {
  /** Undefined while the session is being checked, null for guests. */
  user: User | null | undefined;
  login: (email: string, password: string) => Promise<User>;
  register: (name: string, email: string, password: string) => Promise<User>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;
    api<{ user: User | null }>("/api/auth/me")
      .then(({ user }) => !cancelled && setUser(user))
      .catch((err) => {
        // Can't reach the server: carry on as a guest.
        if (!cancelled) setUser(null);
        console.warn("[auth] couldn't check session", err);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // The socket identifies us from the cookie when it connects, so reconnect when the account changes.
  const lastUserId = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (user === undefined) return;
    const id = user?.id ?? null;
    if (lastUserId.current !== undefined && lastUserId.current !== id && socket.connected) {
      socket.disconnect().connect();
    }
    lastUserId.current = id;
  }, [user]);

  const login = useCallback(async (email: string, password: string) => {
    const { user } = await api<{ user: User }>("/api/auth/login", { method: "POST", body: { email, password } });
    setUser(user);
    return user;
  }, []);

  const register = useCallback(async (name: string, email: string, password: string) => {
    const { user } = await api<{ user: User }>("/api/auth/register", { method: "POST", body: { name, email, password } });
    setUser(user);
    return user;
  }, []);

  const logout = useCallback(async () => {
    await api("/api/auth/logout", { method: "POST" });
    setUser(null);
  }, []);

  const value = useMemo(() => ({ user, login, register, logout }), [user, login, register, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside <AuthProvider>");
  return value;
}

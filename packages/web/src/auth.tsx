"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useNavigate } from "./lib/router.js";
import type { AuthMe } from "@curate-ai/shared";
import { fetchMe, logout as apiLogout, setUnauthorizedHandler } from "./api.js";
import { clearCache } from "./lib/useAsync.js";
import { Loading } from "./components/States.js";

interface AuthState {
  status: "loading" | "ready" | "error";
  me: AuthMe | null;
  refresh: () => Promise<void>;
  logout: () => Promise<void>;
}

const Ctx = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthState["status"]>("loading");
  const [me, setMe] = useState<AuthMe | null>(null);

  const refresh = useCallback(async () => {
    try {
      setMe(await fetchMe());
      setStatus("ready");
    } catch {
      setStatus("error");
    }
  }, []);

  useEffect(() => {
    void refresh();
    // A 401 from any call means the session ended: drop the user so guarded routes redirect.
    setUnauthorizedHandler(() => setMe((m) => (m ? { ...m, user: null } : m)));
    return () => setUnauthorizedHandler(null);
  }, [refresh]);

  // Cached pages belong to one person.
  const userKey = me?.user?.id;
  useEffect(() => () => clearCache(), [userKey]);

  const logout = useCallback(async () => {
    await apiLogout().catch(() => undefined);
    await refresh();
  }, [refresh]);

  const value = useMemo(() => ({ status, me, refresh, logout }), [status, me, refresh, logout]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error("useAuth outside AuthProvider");
  return v;
}

/** Renders children only for a signed-in user; otherwise sends them to /login and back afterwards. */
export function RequireAuth({ children }: { children: ReactNode }) {
  const { status, me } = useAuth();
  const nav = useNavigate();
  const signedOut = status === "error" || (status === "ready" && !me?.user);
  useEffect(() => {
    if (signedOut) nav(`/login?from=${encodeURIComponent(window.location.pathname + window.location.search)}`, { replace: true });
  }, [signedOut]); // eslint-disable-line react-hooks/exhaustive-deps
  if (status === "loading" || signedOut) return <Loading />;
  return <>{children}</>;
}

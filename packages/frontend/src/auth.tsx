import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { Navigate, Outlet, useLocation } from "react-router";
import type { AuthMe } from "@curate-ai/shared";
import { fetchMe, logout as apiLogout, setUnauthorizedHandler } from "./api.js";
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

/** Layout route: renders children only for a signed-in user. */
export function RequireAuth() {
  const { status, me } = useAuth();
  const loc = useLocation();
  if (status === "loading") return <Loading />;
  if (status === "error") return <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />;
  if (!me?.user) return <Navigate to="/login" replace state={{ from: loc.pathname + loc.search }} />;
  return <Outlet />;
}

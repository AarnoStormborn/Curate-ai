import { useState, type FormEvent } from "react";
import { Navigate, useLocation, useNavigate } from "react-router";
import { devLogin, GOOGLE_SIGN_IN_URL } from "../api.js";
import { useAuth } from "../auth.js";
import { ErrorState, Loading } from "../components/States.js";

export function Login() {
  const { status, me, refresh } = useAuth();
  const nav = useNavigate();
  const from = (useLocation().state as { from?: string } | null)?.from ?? "/home";
  const [email, setEmail] = useState("");
  const [err, setErr] = useState<string | null>(null);

  if (status === "loading") return <Loading />;
  if (me?.user) return <Navigate to={from} replace />;

  const submitDev = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setErr(null);
    try {
      await devLogin(email.trim());
      await refresh();
      nav(from, { replace: true });
    } catch (x) {
      setErr(x instanceof Error ? x.message : String(x));
    }
  };

  return (
    <div className="page narrow" style={{ padding: 0 }}>
      <h2>Sign in</h2>
      {status === "error" && <ErrorState message="Can't reach the server." onRetry={() => void refresh()} />}
      {me?.providers.google && <a className="btn primary" href={GOOGLE_SIGN_IN_URL}>Continue with Google</a>}
      {me?.providers.dev && (
        <form onSubmit={(e) => void submitDev(e)} style={{ display: "grid", gap: 8 }}>
          <small>Development sign-in</small>
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Email" placeholder="you@example.com" />
          <button type="submit">Sign in</button>
        </form>
      )}
      {err && <ErrorState message={err} />}
      <small>Private by default. Your notes are only yours.</small>
    </div>
  );
}

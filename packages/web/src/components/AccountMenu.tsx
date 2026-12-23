import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "../lib/router.js";
import { useAuth } from "../auth.js";
import { UserIcon } from "./Icons.js";

/** Account icon with a small panel: who you are, account settings, sign out. */
export function AccountMenu() {
  const { me, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const loc = useLocation();
  useEffect(() => setOpen(false), [loc.pathname]);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent): void => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent): void => { if (e.key === "Escape") { setOpen(false); button.current?.focus(); } };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
  }, [open]);

  const user = me?.user;
  if (!user) return null;
  return (
    <div className="account" ref={box}>
      <button ref={button} type="button" className="iconbtn" aria-label="Account" title="Account" aria-expanded={open} aria-controls="account-menu" onClick={() => setOpen((o) => !o)}>
        <UserIcon />
      </button>
      {open && (
        <div className="menu" id="account-menu">
          <div className="who">
            <b>{user.name}</b>
            {user.email !== user.name && <small>{user.email}</small>}
          </div>
          <Link to="/account" onClick={() => setOpen(false)}>Account settings</Link>
          <Link to="/privacy" onClick={() => setOpen(false)}>Privacy</Link>
          <button type="button" onClick={() => { setOpen(false); void logout(); }}>Sign out</button>
        </div>
      )}
    </div>
  );
}

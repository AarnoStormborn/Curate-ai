import { useEffect, useSyncExternalStore } from "react";
import { flushToasts, pause, resume, snapshot, subscribe } from "../lib/toast.js";

const none: ReturnType<typeof snapshot> = [];

export function Toasts() {
  const toasts = useSyncExternalStore(subscribe, snapshot, () => none);
  useEffect(() => {
    window.addEventListener("pagehide", flushToasts);
    return () => window.removeEventListener("pagehide", flushToasts);
  }, []);
  return (
    <div className="toasts" role="status">
      {toasts.map((t) => (
        <div key={t.id} className="toast" onMouseEnter={() => pause(t.id)} onMouseLeave={() => resume(t.id)} onFocus={() => pause(t.id)} onBlur={() => resume(t.id)}>
          {/* The row that had focus is gone, so hand it to Undo. */}
          {t.message} <button type="button" className="linkbtn" autoFocus onClick={t.undo}>Undo</button>
        </div>
      ))}
    </div>
  );
}

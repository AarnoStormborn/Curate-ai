import { useCallback, useEffect, useRef } from "react";
import type { ReadingPosition } from "@curate-ai/shared";
import { sendProgress } from "../api.js";

const BEAT_MS = 15_000;
const PAGE_DWELL_MS = 5_000;
const IDLE_MS = 120_000;

const uid = (): string => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());

/**
 * Collects reading activity and sends a heartbeat every 15 s and when the tab hides or closes.
 * Pages count as read after 5 s on screen; seconds count only while the tab is visible and the
 * user has acted in the last 2 minutes. Failed beats keep their data and are retried with the next.
 */
export function useReadingProgress(docId: string, pageCount?: number, onResult?: (r: { percent: number | null; status: string }) => void) {
  const position = useRef<ReadingPosition | null>(null);
  const pages = useRef(new Set<number>());
  const pending = useRef(new Set<number>()); // read pages not yet confirmed by the server
  const seconds = useRef(0);
  const lastInput = useRef(Date.now());
  const dwell = useRef(new Map<number, ReturnType<typeof setTimeout>>());
  const cb = useRef(onResult);
  cb.current = onResult;

  const flush = useCallback((keepalive = false) => {
    if (!position.current) return;
    const delta = Math.min(30, Math.round(seconds.current));
    if (delta === 0 && pending.current.size === 0) return;
    const sent = [...pending.current];
    seconds.current -= delta;
    sendProgress(docId, { eventId: uid(), position: position.current, pagesRead: sent, pageCount, secondsDelta: delta }, keepalive)
      .then((r) => {
        sent.forEach((p) => pending.current.delete(p));
        cb.current?.(r);
      })
      .catch(() => {
        seconds.current += delta; // retry with the next beat
      });
  }, [docId, pageCount]);

  useEffect(() => {
    const touch = (): void => { lastInput.current = Date.now(); };
    const tick = setInterval(() => {
      if (document.visibilityState === "visible" && Date.now() - lastInput.current < IDLE_MS) seconds.current += 1;
    }, 1000);
    const beat = setInterval(() => flush(), BEAT_MS);
    const hide = (): void => { if (document.visibilityState === "hidden") flush(true); };
    const events = ["pointermove", "keydown", "scroll", "wheel", "touchstart"] as const;
    events.forEach((e) => window.addEventListener(e, touch, { passive: true, capture: true }));
    document.addEventListener("visibilitychange", hide);
    window.addEventListener("pagehide", () => flush(true));
    const timers = dwell.current;
    return () => {
      clearInterval(tick);
      clearInterval(beat);
      events.forEach((e) => window.removeEventListener(e, touch, { capture: true }));
      document.removeEventListener("visibilitychange", hide);
      timers.forEach(clearTimeout);
      flush(true);
    };
  }, [flush]);

  /** Call as pages enter/leave view (at least half visible = visible). */
  const pageVisible = useCallback((page: number, visible: boolean) => {
    const t = dwell.current.get(page);
    if (t) { clearTimeout(t); dwell.current.delete(page); }
    if (visible && !pages.current.has(page)) {
      dwell.current.set(page, setTimeout(() => {
        pages.current.add(page);
        pending.current.add(page);
        dwell.current.delete(page);
      }, PAGE_DWELL_MS));
    }
  }, []);

  const setPosition = useCallback((p: ReadingPosition) => { position.current = p; }, []);
  /** Text view: the furthest scroll fraction counts as read. */
  const setScroll = useCallback((f: number) => { position.current = { scroll: f }; }, []);

  return { pageVisible, setPosition, setScroll, flush };
}

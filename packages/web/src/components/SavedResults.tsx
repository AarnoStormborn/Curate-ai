import { useEffect, useState } from "react";
import { Link } from "../lib/router.js";
import type { LibraryEntry, NoteSearchResponse } from "@curate-ai/shared";
import { searchNotes } from "../api.js";
import { ItemList } from "./ItemList.js";
import { Empty } from "./States.js";

/** Matches in your library titles and your notes. */
export function SavedResults({ q, items }: { q: string; items: LibraryEntry[] }) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = items.filter((e) => words.every((w) => e.title.toLowerCase().includes(w)));
  const [notes, setNotes] = useState<NoteSearchResponse["results"]>([]);
  const [noteError, setNoteError] = useState(false);
  useEffect(() => {
    const ctl = new AbortController();
    setNotes([]);
    setNoteError(false);
    const t = setTimeout(() => {
      searchNotes(q, ctl.signal).then((r) => setNotes(r.results)).catch(() => { if (!ctl.signal.aborted) setNoteError(true); });
    }, 250);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [q]);

  return (
    <section className="block" aria-label="Your matches">
      {hits.length > 0 && <ItemList items={hits} />}
      {notes.length > 0 && (
        <>
          <h3>In your notes</h3>
          <ul className="itemlist">
            {notes.map((n) => (
              <li key={n.annotationId}>
                <Link to={`/read/${n.documentId}`}>{n.text || n.quote}</Link>
                <small>{n.title}</small>
              </li>
            ))}
          </ul>
        </>
      )}
      {noteError && <small role="alert">Couldn't search your notes.</small>}
      {hits.length === 0 && notes.length === 0 && <Empty>Nothing saved matches “{q}”. Try all papers or find new ones above.</Empty>}
    </section>
  );
}

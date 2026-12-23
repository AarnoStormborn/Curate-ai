import { Link } from "../lib/router.js";
import type { LibraryEntry } from "@curate-ai/shared";

const LABEL = { unread: "To read", reading: "Reading", finished: "Read" } as const;

/** Compact rows: title and where you are in it. */
export function ItemList({ items }: { items: LibraryEntry[] }) {
  return (
    <ul className="itemlist">
      {items.map((e) => (
        <li key={e.documentId}>
          <Link to={`/read/${e.documentId}`}>{e.title}</Link>
          <small>{[e.source, LABEL[e.status], e.percent ? `${e.percent}%` : ""].filter(Boolean).join(" · ")}</small>
        </li>
      ))}
    </ul>
  );
}

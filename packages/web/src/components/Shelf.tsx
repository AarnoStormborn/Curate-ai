import { Link } from "../lib/router.js";
import type { LibraryItem } from "@curate-ai/shared";

export function Shelf({ items }: { items: (Pick<LibraryItem, "documentId" | "title" | "status"> & { access?: LibraryItem["access"] })[] }) {
  return (
    <section aria-label="Your shelf">
      <h3>Your shelf</h3>
      <div className="shelf">
        {items.map((it) => (
          <Link key={it.documentId} to={`/read/${it.documentId}`} className={`spine ${it.status === "finished" ? "done" : ""} ${it.access === "paywalled" ? "paid" : ""}`} title={it.title}>
            {it.title}
          </Link>
        ))}
      </div>
    </section>
  );
}

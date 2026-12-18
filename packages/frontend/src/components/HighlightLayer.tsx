import type { Annotation } from "@curate-ai/shared";

/** Coloured rectangles over one PDF page. Never intercepts the mouse, so text stays selectable. */
export function HighlightLayer({ page, items }: { page: number; items: Annotation[] }) {
  return (
    <>
      {items.map((a) =>
        a.anchor?.type === "pdf" && a.anchor.page === page
          ? a.anchor.rects.map((r, i) => (
              <div key={`${a.id}-${i}`} className={`hl ${a.color ?? "yellow"}`} data-id={a.id}
                style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` }} />
            ))
          : null,
      )}
    </>
  );
}

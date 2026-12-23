import type { AnnotationColor } from "@curate-ai/shared";
import type { Pending } from "../lib/anchors.js";

const COLORS: AnnotationColor[] = ["yellow", "green", "blue", "pink"];

export function SelectionToolbar({ pending, onPick }: { pending: Pending; onPick: (c: AnnotationColor, comment: boolean) => void }) {
  return (
    <div className="seltools" role="toolbar" aria-label="Highlight selection"
      style={{ left: Math.max(8, pending.x), top: Math.max(8, pending.y - 48) }}
      onMouseDown={(e) => e.preventDefault()}>
      {COLORS.map((c) => (
        <button key={c} type="button" className={`dot ${c}`} aria-label={`Highlight ${c}`} onClick={() => onPick(c, false)} />
      ))}
      <button type="button" onClick={() => onPick("yellow", true)}>Comment</button>
    </div>
  );
}

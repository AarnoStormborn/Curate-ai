import { Link } from "../lib/router.js";
import { fetchNextRecommendation } from "../api.js";
import { useOptional } from "../lib/useOptional.js";
import { Reason } from "./Reason.js";

/** One paper from the library to read next, with the papers that led to it. Hidden until there is a real match. */
export function ReadNextCard() {
  const rec = useOptional((s) => fetchNextRecommendation(s), (d) => d.recommendation, "next");
  if (!rec) return null;
  return (
    <section className="readnext" aria-label="Read next">
      <small>Read next</small>
      <h3><Link to={`/read/${rec.documentId}`}>{rec.title}</Link></h3>
      <Reason because={rec.because} lead="Because you read or highlighted papers like" />
    </section>
  );
}

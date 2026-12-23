import { Link } from "../lib/router.js";
import { fetchSources } from "../api.js";
import { useOptional } from "../lib/useOptional.js";
import { daysUntil, renewalText } from "../lib/sources.js";

/** Paid sources renewing within 30 days. Hidden when there are none. */
export function RenewalsStrip() {
  const soon = useOptional(
    (s) => fetchSources(s),
    (list) => {
      const due = list.filter((x) => x.isPaid && (daysUntil(x.renewsOn) ?? Infinity) <= 30).sort((a, b) => (daysUntil(a.renewsOn) ?? 0) - (daysUntil(b.renewsOn) ?? 0));
      return due.length ? due : null;
    },
    "renewals",
  );
  if (!soon) return null;
  return (
    <section className="readnext" aria-label="Upcoming renewals">
      <small>Renewing soon · <Link to="/graph#sources">All sources</Link></small>
      <ul style={{ listStyle: "none", padding: 0, margin: "6px 0 0" }}>
        {soon.map((s) => <li key={s.id}>{s.name} <small className="renewsoon">{renewalText(s.renewsOn)?.text}</small></li>)}
      </ul>
    </section>
  );
}

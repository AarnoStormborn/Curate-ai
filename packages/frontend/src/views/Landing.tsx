import { Link } from "react-router";

const STEPS = [
  ["Find", "Search, or paste a link or DOI."],
  ["Read", "Your place is kept, page by page."],
  ["Mark", "Comment on the exact sentence."],
  ["Connect", "See how your collection fits together."],
];

// Static preview of the reading graph: node fill shows status (hollow = to read, mark = reading, solid = read).
const NODES = [
  [60, 150, "read"], [170, 70, "read"], [180, 230, "reading"], [300, 140, "read"],
  [420, 60, "reading"], [430, 220, "unread"], [560, 130, "unread"], [650, 210, "unread"],
] as const;
const EDGES = [[0, 1], [0, 2], [1, 3], [2, 3], [3, 4], [3, 5], [4, 6], [5, 6], [6, 7]] as const;
const FILL = { read: "var(--accent)", reading: "var(--mark)", unread: "var(--surface)" } as const;

export function Landing() {
  return (
    <>
      <header style={{ textAlign: "center", padding: "48px 0 40px", maxWidth: 620, margin: "auto" }}>
        <h1>More papers than anyone can read.<br /><mark>Keep what matters.</mark></h1>
        <p className="muted" style={{ fontSize: 17 }}>
          Curate AI turns a pile of tabs into a collection you can think with. Free for students and researchers.
        </p>
        <Link className="btn primary" to="/login">Get started</Link>
      </header>
      <ol className="steps">
        {STEPS.map(([t, d]) => (
          <li key={t}><h3>{t}</h3><small>{d}</small></li>
        ))}
      </ol>
      <section style={{ textAlign: "center", marginTop: 56 }}>
        <h2>Watch your collection connect.</h2>
        <svg viewBox="0 0 720 280" role="img" aria-label="Papers linked to each other, coloured by whether they are to read, being read, or read" style={{ width: "100%", maxWidth: 720 }}>
          {EDGES.map(([a, b]) => (
            <line key={`${a}-${b}`} x1={NODES[a][0]} y1={NODES[a][1]} x2={NODES[b][0]} y2={NODES[b][1]} stroke="var(--border)" strokeWidth="2" />
          ))}
          {NODES.map(([x, y, s]) => (
            <circle key={`${x}-${y}`} cx={x} cy={y} r="14" fill={FILL[s]} stroke="var(--accent)" strokeWidth="2" />
          ))}
        </svg>
        <div className="legend muted">
          <span><i />To read</span>
          <span><i style={{ background: "var(--mark)" }} />Reading</span>
          <span><i style={{ background: "var(--accent)" }} />Read</span>
        </div>
      </section>
      <section style={{ textAlign: "center", marginTop: 56 }}>
        <h2 style={{ marginBottom: 8 }}>Start your collection.</h2>
        <p className="muted">Free for students and researchers.</p>
        <Link className="btn primary" to="/login">Get started</Link>
        <p><small><Link to="/privacy">Privacy</Link></small></p>
      </section>
    </>
  );
}

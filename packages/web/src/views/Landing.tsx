import { Link } from "../lib/router.js";
import { TabPile } from "../components/TabPile.js";
import { LandingGraph } from "../components/LandingGraph.js";

const STEPS = [
  ["Find", "Search, or paste a link or DOI."],
  ["Read", "Your place is kept, page by page."],
  ["Mark", "Comment on the exact sentence."],
  ["Connect", "See how your collection fits together."],
];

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
      <TabPile />
      <ol className="steps">
        {STEPS.map(([t, d]) => (
          <li key={t}><h3>{t}</h3><small>{d}</small></li>
        ))}
      </ol>
      <section style={{ textAlign: "center", marginTop: 56 }}>
        <h2>Watch your collection connect.</h2>
        <p className="muted">Each paper you add finds its neighbours.</p>
        <LandingGraph />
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

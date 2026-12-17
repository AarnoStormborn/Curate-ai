import { Link } from "react-router";

export function Landing() {
  return (
    <header style={{ textAlign: "center", padding: "48px 0", maxWidth: 620, margin: "auto" }}>
      <h1>More papers than anyone can read.<br /><mark>Keep what matters.</mark></h1>
      <p className="muted">Curate AI turns a pile of tabs into a collection you can think with. Free for students and researchers.</p>
      <Link className="btn primary" to="/login">Get started</Link>
    </header>
  );
}

import { Link } from "../lib/router.js";
import type { Workbench } from "@curate-ai/shared";
import { PageStrip } from "./PageStrip.js";

export function ResumeCard({ resume }: { resume: NonNullable<Workbench["resume"]> }) {
  const meta = [resume.authors.slice(0, 2).join(", "), resume.year ?? "", resume.percent != null ? `${resume.percent}% read` : ""].filter(Boolean).join(" · ");
  return (
    <section className="resume" aria-label="Continue reading">
      <div>
        <small>Continue reading</small>
        <h2 style={{ marginTop: 6 }}>{resume.title}</h2>
        <small>{meta}</small>
        {resume.lastHighlight && (
          <blockquote>“{resume.lastHighlight.quote}”{resume.lastHighlight.page ? <small> — p. {resume.lastHighlight.page}</small> : null}</blockquote>
        )}
      </div>
      <Link className="btn primary" to={`/read/${resume.documentId}`}>Resume</Link>
      {resume.pageCount && resume.pageCount > 1 ? (
        <div className="pagesrow"><PageStrip pageCount={resume.pageCount} pagesRead={resume.pagesRead} current={resume.lastPage} /></div>
      ) : null}
    </section>
  );
}

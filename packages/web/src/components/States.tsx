import type { ReactNode } from "react";

/** Shaped placeholder; the label is for screen readers. */
export const Loading = ({ label = "Loading…" }: { label?: string }) => (
  <div className="skeleton" role="status">
    <span className="sr">{label}</span>
    {[0, 1, 2].map((i) => <div key={i} aria-hidden="true"><i /><i /></div>)}
  </div>
);
export const Empty = ({ children }: { children: ReactNode }) => <div className="state">{children}</div>;
const plain = (m: string): string => (/^(internal error|failed to fetch|internal server error)$/i.test(m) ? "Something went wrong on our side." : m);
export const ErrorState = ({ message, onRetry }: { message: string; onRetry?: () => void }) => (
  <div className="state error" role="alert">
    <p>{plain(message)}</p>
    {onRetry && <button type="button" onClick={onRetry}>Try again</button>}
  </div>
);

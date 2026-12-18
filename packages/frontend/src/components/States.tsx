import type { ReactNode } from "react";

export const Loading = ({ label = "Loading…" }: { label?: string }) => (
  <div className="state" role="status">{label}</div>
);
export const Empty = ({ children }: { children: ReactNode }) => <div className="state">{children}</div>;
export const ErrorState = ({ message, onRetry }: { message: string; onRetry?: () => void }) => (
  <div className="state error" role="alert">
    <p>{message}</p>
    {onRetry && <button type="button" onClick={onRetry}>Try again</button>}
  </div>
);

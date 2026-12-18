import type { Because } from "@curate-ai/shared";
import { becauseText } from "../lib/useOptional.js";

/** The one-line "why" shown with every suggestion. */
export const Reason = ({ because, lead }: { because: Because[]; lead?: string }) =>
  because.length ? <small className="reason">{becauseText(because, lead)}</small> : null;

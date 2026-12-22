import { useEffect, useRef } from "react";
import { useLocation } from "../lib/router.js";
import { Graph } from "./Graph.js";
import { Sources } from "./Sources.js";

/** One page: how your papers connect, and where they come from. */
export function GraphAndSources() {
  const { hash } = useLocation();
  const sources = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (hash !== "#sources") return;
    const go = (): void => sources.current?.scrollIntoView?.();
    // The graph above loads later and pushes this section down, so try again as it settles.
    const later = [0, 250, 700, 1500].map((ms) => setTimeout(go, ms));
    return () => later.forEach(clearTimeout);
  }, [hash]);
  return (
    <>
      <Graph />
      <div id="sources" className="block ruled" ref={sources}><Sources /></div>
    </>
  );
}

"use client";
import { useEffect, useRef, useState } from "react";

const PTS: [string, number, number][] = [["Attention", 380, 165], ["BERT", 220, 90], ["DPR", 540, 100], ["RAG", 650, 215], ["SBERT", 160, 235], ["ColBERT", 330, 270], ["Lost in the Middle", 510, 265]];
const E: [number, number][] = [[0, 1], [0, 2], [1, 4], [2, 3], [4, 5], [0, 5], [2, 6], [0, 6], [1, 2], [3, 6]];
type St = "" | "reading" | "read";
/** Each step: node, its new state, caption. */
export const SCRIPT: [number, St, string][] = [
  [0, "", "Added: Attention"], [0, "reading", "Reading Attention"], [1, "", "Added: BERT"], [0, "read", "Finished Attention"],
  [2, "", "Added: DPR"], [1, "reading", "Reading BERT"], [4, "", "Added: SBERT"], [1, "read", "Finished BERT"],
  [3, "", "Added: RAG"], [2, "reading", "Reading DPR"], [5, "", "Added: ColBERT"], [2, "read", "Finished DPR"],
  [6, "", "Added: Lost in the Middle"], [4, "read", "Finished SBERT"], [3, "reading", "Reading next: RAG"],
];
const TICK_MS = 420;
const PAUSE_TICKS = 6;

type View = { on: boolean[]; state: St[]; hot: number; say: string };
const blank = (): View => ({ on: PTS.map(() => false), state: PTS.map(() => ""), hot: -1, say: "" });

/** Replays the script up to `steps` entries. */
export function viewAt(steps: number): View {
  const v = blank();
  for (let s = 0; s < steps; s++) {
    const [i, st, say] = SCRIPT[s]!;
    v.on[i] = true; v.state[i] = st; v.hot = i; v.say = say;
  }
  return v;
}

/** Landing animation: papers appear, link up and get read, on a loop. Starts only when visible; static when motion is reduced. */
export function LandingGraph() {
  // Finished drawing until it starts to replay, so the box is never empty.
  const [step, setStep] = useState(SCRIPT.length);
  const [playing, setPlaying] = useState(false);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const reduced = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (!reduced) setPlaying(true);
  }, []);
  const wait = useRef(0);
  const box = useRef<SVGSVGElement>(null);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined" || !box.current) return setVisible(true);
    const io = new IntersectionObserver((e) => setVisible(e[0]!.isIntersecting), { threshold: 0.3 });
    io.observe(box.current);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!playing || !visible) return;
    const id = setInterval(() => {
      setStep((s) => {
        if (s >= SCRIPT.length) { if (++wait.current < PAUSE_TICKS) return s; wait.current = 0; return 1; }
        return s + 1;
      });
    }, TICK_MS);
    return () => clearInterval(id);
  }, [playing, visible]);

  const v = viewAt(step);
  return (
    <div className="graphbox">
      <svg ref={box} viewBox="0 0 760 330" role="img" aria-label="Animated reading graph: papers appear, link to each other and change colour as they are read">
        {E.map(([a, b], k) => {
          const both = v.on[a]! && v.on[b]!;
          return <line key={k} className={`edge${both ? " on" : ""}${both && (a === v.hot || b === v.hot) ? " hot" : ""}`} pathLength={1}
            x1={PTS[a]![1]} y1={PTS[a]![2]} x2={PTS[b]![1]} y2={PTS[b]![2]} />;
        })}
        {PTS.map(([name, x, y], i) => (
          <g key={name} className={`node${v.on[i] ? " on" : ""}${v.state[i] ? ` ${v.state[i]}` : ""}`}>
            <circle cx={x} cy={y} r={v.state[i] === "read" ? 17 : 12} />
            <text x={x} y={y + 36}>{name}</text>
          </g>
        ))}
      </svg>
      <div className="legend">
        <span><i />To read</span>
        <span><i style={{ background: "var(--mark)" }} />Reading</span>
        <span><i style={{ background: "var(--accent)" }} />Read</span>
        <span aria-hidden="true">{v.say}</span>
        <button type="button" onClick={() => setPlaying((p) => !p)}>{playing ? "Pause" : "Play"}</button>
      </div>
    </div>
  );
}

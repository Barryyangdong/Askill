import type { ReactNode } from "react";
import "./researchPath.css";

// 共用一套小图例。走势和栏位仅用于解释步骤，不代表市场读数。
const scenes = {
  opening: <><rect x="3" y="7" width="30" height="22" rx="5" /><path d="M10 14h15m-15 7h9" /><rect x="23" y="19" width="30" height="22" rx="5" className="rp-paper"/><path d="M30 26h16m-16 7h10" /></>,
  challenge: <><path d="M4 9h22l8 8-8 8H4zM52 39H30l-8-8 8-8h22z" /><path d="M11 17h11m-3-4 4 4-4 4m26 10H34m3-4-4 4 4 4" /></>,
  revise: <><rect x="9" y="4" width="30" height="39" rx="5" /><path d="M16 13h16m-16 8h8m-8 8h4" /><path className="rp-paper" d="m26 29 17-17 6 6-17 17-8 2z"/><path d="m39 16 6 6"/></>,
  compare: <><path d="M7 13h42M28 7v34m-10 0h20M15 13 5 31h20L15 13Zm26 0L31 31h20L41 13Z"/><circle cx="28" cy="13" r="4" className="rp-paper"/></>,
  profile: <><path d="M6 41h44M10 41V11l21-6v36m0-24h15v24"/><path d="M17 16h7m-7 7h7m-7 7h7m13-6h3m-3 7h3"/></>,
  financials: <><rect x="6" y="22" width="10" height="18" rx="2"/><rect x="23" y="7" width="10" height="33" rx="2"/><rect x="40" y="14" width="10" height="26" rx="2"/></>,
  estimates: <><path d="M6 36l12-10 10 5 19-19m-10 0h10v10"/><path d="M6 40h44M6 6v34" opacity=".55"/><circle cx="18" cy="26" r="3" className="rp-paper"/><circle cx="28" cy="31" r="3" className="rp-paper"/></>,
  valuation: <><circle cx="27" cy="24" r="18"/><path d="M8 24h39m-27 0 7-11 7 11-7 11zM27 6v7m0 22v7"/></>,
  risk: <><path d="M28 4 46 11v10q0 15-18 23Q10 36 10 21V11z"/><path d="m19 24 6 6 12-13"/></>,
  report: <><rect x="7" y="11" width="29" height="32" rx="4"/><rect x="16" y="4" width="31" height="33" rx="4" className="rp-paper"/><path d="M23 13h17m-17 7h17m-17 7h10"/></>,
  verify: <><rect x="4" y="9" width="43" height="30" rx="4"/><circle cx="16" cy="21" r="4"/><path d="M9 32c1-8 13-8 14 0m5-14h12m-12 6h6"/><circle cx="42" cy="33" r="10" className="rp-paper"/><path d="m38 33 3 3 6-7"/></>,
  board: <><rect x="6" y="7" width="44" height="34" rx="4"/><path d="M6 17h44M17 17v24m-7-17h3m-3 9h3m11-9h17m-17 9h11"/></>,
  query: <><rect x="6" y="6" width="33" height="35" rx="4"/><path d="M13 14h20m-20 7h9m-9 7h6"/><circle cx="34" cy="27" r="10" className="rp-paper"/><path d="m41 34 8 8"/></>,
  send: <><path d="M5 21 50 5 37 43 24 31l-8 7 1-12z"/><path d="m17 26 25-15-18 20"/></>,
};

export type ResearchScene = keyof typeof scenes;
type Step = { scene: ResearchScene; title: string; detail: ReactNode; action?: { open: boolean; onClick: () => void }; state?: "active" | "done" | "warn" | "pending" };

export function ResearchPath({ label, steps }: { label: string; steps: Step[] }) {
  return <div className="research-path">
    <ol aria-label={label} data-size={steps.length}>
      {steps.map(({ scene, title, detail, state, action }, index) =>
        <li key={scene + title} data-state={state} aria-current={state === "active" ? "step" : undefined}>
          <svg viewBox="0 0 56 48" className="rp-art" aria-hidden="true" fill="currentColor" fillOpacity=".13" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">{scenes[scene]}</svg>
          <div>
            <strong><span aria-hidden="true" className="num">{String(index + 1).padStart(2, "0")}</span>{title}</strong>
            <small>{detail}</small>
          </div>
          {action && <button type="button" className="rp-select" aria-expanded={action.open}
            aria-label={`${title} · ${detail} · 阶段记录`} onClick={action.onClick} />}
        </li>)}
    </ol>
  </div>;
}

import { Fragment, useRef, type CSSProperties } from "react";
import { shortModeTitle } from "@/lib/mentorJournal";
import type { Persona, PersonaSources } from "@/lib/mentorHall";
import { Prose, Refs } from "./mentorParts";
import "./mentorMatrix.css";

interface MatrixProps {
  persona: Persona;
  links: NonNullable<PersonaSources>["links"] | null;
  stageId: string;
  modeId: string;
  onPick: (stage: string, mode: string) => void;
  onOpen?: (stage: string, mode: string) => void;
}

function stageLabel(name: string) {
  const first = name.split(/[（(，、：]/)[0]?.trim();
  return first && first.length >= 2 ? first : name;
}

/** 每个亮格只代表档案里明确写出的阶段关联。案例属于打法，不推断逐条案例所处的阶段。 */
export function MentorMatrix({ persona, links, stageId, modeId, onPick, onOpen }: MatrixProps) {
  const evidence = useRef<HTMLDivElement>(null);
  const { stages } = persona.cycle;
  const { modes } = persona;
  const stage = stages.find(s => s.id === stageId);
  const mode = modes.find(m => m.id === modeId && m.stages.includes(stageId));
  const conflicts = persona.behavior?.filter(b => b.conflict) ?? [];
  const count = modes.reduce((sum, item) => sum + item.cases.length, 0);
  function choose(stage: string, mode: string) {
    onPick(stage, mode);
    // 只有上下排列时才移动视口，宽屏让矩阵一直留在原位。
    const el = evidence.current;
    if (el && el.getBoundingClientRect().top > (el.previousElementSibling?.getBoundingClientRect().top ?? Infinity) + 4) {
      requestAnimationFrame(() => el.scrollIntoView({ block: "nearest" }));
    }
  }
  if (!stages.length || !modes.length) return null;
  return <section className="mx-hall" aria-label={persona.name + "的阶段与打法"}>
    <div className="mx-summary">
      <div className="mx-stat"><b>人物档案</b><span>依据 {persona.basis.quotes} 条公开发言</span></div>
      <dl>
        {[["阶段", stages.length], ["打法", modes.length], ["案例条目", count], ["差异标记", conflicts.length]].map(([key, value]) =>
          <div key={key}><dt>{key}</dt><dd className="num">{value}</dd></div>)}
      </dl>
      {onOpen && <button type="button" className="mx-more" onClick={() => onOpen(stageId, modeId)}>完整打法 ↗</button>}
    </div>
    <div className="mx-pair">
      <div className="mx-chart">
        <div className="mx-heading"><h3>阶段与打法</h3><span><i/> 档案有关联　· 未标注</span></div>
        <div className="mx-map" style={{ "--mx-cols": stages.length } as CSSProperties}>
          <span className="mx-axis">打法 / 阶段</span>
          {stages.map(s => <button key={s.id} type="button" className="mx-col" data-on={s.id === stageId || undefined}
            aria-label={s.name} title={s.name} onClick={() => choose(s.id, modes.find(m => m.stages.includes(s.id))?.id ?? "")}>
            <span>{stageLabel(s.name)}</span>
          </button>)}
          {modes.map(m => <Fragment key={m.id}>
            <button type="button" className="mx-axis" title={m.title} data-on={m.id === mode?.id || undefined}
              onClick={() => choose(m.stages.includes(stageId) ? stageId : m.stages[0] ?? "", m.id)}>
              <span>{shortModeTitle(m.title)}</span>
            </button>
            {stages.map(s => m.stages.includes(s.id)
              ? <button key={s.id} type="button" className="mx-hit" aria-label={s.name + " · " + m.title}
                title={s.name + " · " + m.title} aria-pressed={s.id === stageId && m.id === mode?.id}
                onClick={() => choose(s.id, m.id)}><i/></button>
              : <span key={s.id} className="mx-empty" aria-hidden="true"/>)}
          </Fragment>)}
        </div>
        <p className="mx-note">点菱形查看案例与出处。列序不代表时间，关联不代表胜率。</p>
      </div>
      <div className="mx-evidence" ref={evidence}>
        <div aria-live="polite">
          <div className="mx-stage">{stage?.name}</div>
          {mode ? <h4>{mode.title}</h4> : <p className="mx-note">档案没有为该阶段标注打法。</p>}
        </div>
        {stage && <details key={stage.id}><summary>阶段特征与出处</summary>
          <ul>{stage.signs.map((sign, i) => <li key={i}><Prose text={sign}/></li>)}</ul>
          <Refs refs={stage.refs} links={links}/>
        </details>}
        {mode && <Fragment key={mode.id}>
          <details><summary>适用背景与失效条件</summary>
            <p><b>背景</b>　<Prose text={mode.setup}/></p>
            <p><b>失效</b>　<Prose text={mode.invalid}/></p>
            <Refs refs={mode.refs} links={links}/>
          </details>
          <div className="mx-heading"><h5>打法案例</h5><span>{mode.cases.length} 条</span></div>
          {mode.cases.length ? <div className="mx-cases">
            {[...mode.cases].sort((a, b) => a.date.localeCompare(b.date)).map((c, i) =>
              <details key={i}><summary><time className="num">{c.date}</time>{c.stock}</summary>
                <p><Prose text={c.what}/></p><p><b>结果</b>　<Prose text={c.outcome}/></p><Refs refs={c.refs} links={links}/>
              </details>)}
          </div> : <p className="mx-note">档案未列出该打法的案例。</p>}
          <p className="mx-note">案例按打法归档，未逐条标注阶段，可能涉及同一事件。</p>
        </Fragment>}
      </div>
    </div>
    {!!conflicts.length && <div className="mx-diffs">
      <h4>自述与公开记录的差异</h4>
      {conflicts.map((b, i) => <details key={i}><summary>{b.topic}</summary>
        <p><b>公开记录</b>　<Prose text={b.observed}/></p>
        <p><b>对照</b>　<Prose text={b.conflict!}/></p><p className="mx-note">{b.sample}</p>
      </details>)}
    </div>}
  </section>;
}

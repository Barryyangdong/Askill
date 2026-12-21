import type { ReactNode, ElementType } from "react";
import { BoardExpandedContext } from "../review/panelVariant";
import { Activity, ChartColumn, Layers, CircleDollarSign, TriangleAlert, Globe, LockKeyhole } from "lucide-react";
import { BandTrace } from "../review/blocks/BandTrace";
import { TopicGrid } from "./TopicGrid";
import { useLayoutEffect, useRef, useState } from "react";
import { ArrowUpRight, Maximize2, Minimize2, Sparkles, X } from "lucide-react";
import { useAiDockState } from "../../../core/ai/dockState";
import { useAiPage } from "../../../core/ai/pageContext";
import { openStock } from "@/lib/stockDrawer";
import {
  focusContext,
  linkTopics,
  type Lens,
  type Market,
  type Picked,
  type Point,
  type Row,
  type Stock,
} from "./model";
import { Plot, TimeCursor } from "./Plot";
import "./atlas.css";

export interface AtlasControls {
  focus: number | null;
  onFocus: (index: number | null) => void;
  active: boolean;
}

type Detail = (id: string, picked: Picked, select: (p: Picked) => void) => ReactNode;
const icons = [Activity, ChartColumn, Layers, CircleDollarSign, TriangleAlert, Globe];
function position(index: number, focus: number | null) {
  if (focus == null) return {};
  if (index === focus) return { gridArea: "1 / 3 / 10 / 4" };
  const slot = index > focus ? index - 1 : index;
  if (slot === 34) return { gridColumn: "4 / 6", gridRow: 9 };
  return { gridColumn: slot < 18 ? (slot % 2) + 1 : (slot % 2) + 4, gridRow: Math.floor((slot % 18) / 2) + 1 };
}

/** Measure the panel hosts only when their box changes, never per quote. */
function useCapacity() {
  const ref = useRef<HTMLDivElement>(null);
  const [capacity, set] = useState(4);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const observer = new ResizeObserver(([entry]) => {
      const h = entry?.contentRect.height ?? 0;
      set(Math.max(1, Math.floor(h / (parseFloat(getComputedStyle(box).fontSize) * 1.94))));
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  return { ref, capacity };
}

function Panel({
  lens,
  index,
  focus,
  link,
  select,
  choose,
  onFocus,
  detail,
  icon,
  picked,
}: {
  detail?: Detail;
  icon?: ElementType;
  picked: Picked;
  lens: Lens;
  index: number;
  focus: number | null;
  link: ReturnType<typeof linkTopics>;
  select: (p: Picked) => void;
  choose?: (p: Point) => void;
  onFocus: AtlasControls["onFocus"];
}) {
  const big = index === focus,
    side = focus != null && !big;
  const { ref, capacity } = useCapacity();
  const Icon = icon ?? (lens.private ? LockKeyhole : icons[Math.floor(index / 6) % icons.length]!);
  const full = big && lens.id ? detail?.(lens.id, picked, select) : null;
  const toggle = () => onFocus(big ? null : index);
  const tag = (name: string) => select({ topic: name });
  const chooseStock = (s: Stock) => select({ stock: s });
  const { match, codes } = link;
  const linked = lens.rows.some(match);
  // 小窗优先显示有股票的梯队，聚焦后仍按原顺序保留空层。
  const occupied = lens.kind === "ladder" && !big ? lens.rows.filter((r) => r.members?.length) : [];
  const candidates = occupied.length ? occupied : lens.rows;
  const ordered =
    linked && candidates.length > (side ? 1 : capacity) && !big && !lens.points && lens.kind !== "topics"
      ? [...candidates.filter(match), ...candidates.filter((r) => !match(r))]
      : candidates;
  const max = Math.max(1, ...lens.rows.map((r) => r.weight ?? 0));
  const points = lens.points?.some((p) => p.y != null) ? lens.points : null;
  const heat = lens.kind === "topics";
  const rows = big ? ordered : ordered.slice(0, side ? 1 : capacity);
  const pickRow = (r: Row) => (r.stock ? chooseStock(r.stock) : r.topic ? tag(r.topic) : toggle());
  const chip = (s: Stock) => (
    <button
      type="button"
      key={s.code}
      aria-pressed={codes.has(s.code)}
      title={s.name + " " + s.code}
      onClick={() => chooseStock(s)}
    >
      {s.name}
    </button>
  );
  return (
    <section
      className="am-panel"
      data-id={index}
      data-module={lens.id}
      data-private={lens.private || undefined}
      data-linked={linked || undefined}
      data-kind={lens.kind}
      data-big={big || undefined}
      data-side={side || undefined}
      style={position(index, focus)}
      aria-label={lens.title}
    >
      <button
        type="button"
        className="am-head"
        onClick={toggle}
        aria-expanded={big}
        title={(big ? "恢复全局" : "聚焦") + " · " + lens.title + (lens.caption ? " · " + lens.caption : "")}
      >
        <span>
          <Icon aria-hidden="true" />
        </span>
        <strong>{lens.title}</strong>
        <small>{lens.caption}</small>
        {big ? <Minimize2 /> : <Maximize2 />}
      </button>
      <div ref={ref} className="am-body" data-full={!!full || undefined}>
        {full && (
          <div className="am-native">
            <BoardExpandedContext.Provider value>{full}</BoardExpandedContext.Provider>
          </div>
        )}
        {(!full || linked || heat || lens.points?.some((p) => p.day || p.minute != null)) && (
          <>
            {points && full && choose && (
              <div className="am-days">
                <span>{points.some((p) => p.day) ? "切换交易日" : "联动回放"}</span>
                {points
                  .filter((p) => p.y != null)
                  .slice(-8)
                  .map((p) => (
                    <button
                      type="button"
                      key={p.label}
                      title={p.label + " · " + p.y + (lens.unit ?? "")}
                      onClick={() => choose(p)}
                    >
                      {p.label}
                    </button>
                  ))}
              </div>
            )}
            {points && !full && (
              <Plot
                points={points}
                unit={lens.unit}
                bars={lens.kind === "bars"}
                distribution={lens.distribution}
                highlight={new Set(lens.rows.filter(match).map((r) => r.label))}
                label={lens.title}
                choose={choose}
              />
            )}
            {heat && ordered.length > 0 && (
              <TopicGrid
                rows={ordered.slice(0, side ? 2 : big ? 12 : 6)}
                select={tag}
                match={match}
                dim={linked}
                selected={link.selected ? undefined : [...link.names][0]}
              />
            )}
            {((!points && !heat) || big) && (!full || linked) && rows.length > 0 && (
              <div className="am-rows">
                {(full && linked ? rows.filter(match).slice(0, 6) : rows).map((r, i) => {
                  const members = r.members;
                  const list =
                    members && linked
                      ? [...members.filter((s) => codes.has(s.code)), ...members.filter((s) => !codes.has(s.code))]
                      : members;
                  return (
                    <div
                      key={r.eventId ?? [r.label, r.time, r.stock?.code, i].join("-")}
                      data-event-id={r.eventId}
                      className="am-entry"
                      data-chips={(list && list.length > 0 && (big || lens.kind === "ladder")) || undefined}
                      data-hit={match(r) || undefined}
                    >
                      <button
                        type="button"
                        className="am-row"
                        onClick={() => pickRow(r)}
                        title={[r.label, r.value, r.note].filter(Boolean).join(" · ")}
                      >
                        <span>{r.label}</span>
                        {r.weight != null && (
                          <span className="am-meter" data-flow={lens.id === "flow" || undefined}>
                            <i data-tone={r.tone} style={{ width: (100 * r.weight) / max + "%" }} />
                          </span>
                        )}
                        {r.note && <small>{r.note}</small>}
                        <b data-tone={r.tone}>{r.value}</b>
                      </button>
                      {list && list.length > 0 && (big || lens.kind === "ladder") && (
                        <div className="am-chips">{(big ? list : list.slice(0, side ? 1 : 2)).map(chip)}</div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {!full && !points && !rows.length && <div className="am-empty">{lens.empty || "这一时点没有对应读数"}</div>}
          </>
        )}
      </div>
    </section>
  );
}

// Isolate cursor updates so only chart subscribers rerender on pointer movement.
function SynchronizedCharts({ children }: { children: ReactNode }) {
  const [day, move] = useState<string | null>(null);
  return <TimeCursor.Provider value={{ day, move }}>{children}</TimeCursor.Provider>;
}

export function Atlas({
  market: m,
  focus,
  onFocus,
  choose,
  active,
  detail,
  icon,
  picked: external,
  onPick,
}: AtlasControls & {
  picked?: Picked;
  onPick?: (p: Picked) => void;
  detail?: Detail;
  icon?: (id: string) => ElementType | undefined;
  market: Market;
  choose?: (p: Point) => void;
}) {
  const [local, setLocal] = useState<Picked>(null);
  const picked = external === undefined ? local : external,
    setPicked = onPick ?? setLocal;
  const link = linkTopics(m.topics, picked);
  const selected = link.selected;
  const ai = active ? focusContext(m, focus, picked) : null;
  useAiPage(ai);
  const grid = useRef<HTMLDivElement>(null);
  const boxes = useRef<DOMRect[]>([]);
  const change = (target: number | null) => {
    boxes.current = Array.from(grid.current?.children ?? [], (e) => e.getBoundingClientRect());
    onFocus(target);
  };
  useLayoutEffect(() => {
    const prev = boxes.current;
    boxes.current = [];
    if (!prev.length || !grid.current) return;
    const els = Array.from(grid.current.children);
    const next = els.map((e) => e.getBoundingClientRect());
    const mobile = grid.current.clientWidth < 760;
    if (mobile) grid.current.parentElement?.scrollTo(0, 0);
    if (mobile || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const animations = els.map((e, i) => {
      const a = prev[i]!,
        b = next[i]!;
      return e.animate(
        [
          {
            transform:
              "translate(" +
              (a.left - b.left) +
              "px," +
              (a.top - b.top) +
              "px) scale(" +
              a.width / b.width +
              "," +
              a.height / b.height +
              ")",
          },
          { transform: "none" },
        ],
        { duration: 265, easing: "cubic-bezier(.22,.75,.22,1)" },
      );
    });
    return () => animations.forEach((a) => a.cancel());
  }, [focus]);
  const select = (p: Picked) => {
    if (p && ("stock" in p ? p.stock.code === selected?.code : picked && "topic" in picked && p.topic === picked.topic))
      setPicked(null);
    else setPicked(p);
  };
  const topic = m.topics.find((t) => link.names.has(t.name));
  return (
    <div className="am" data-focused={focus != null || undefined} data-live={m.live || undefined}>
      <div className="am-strip">
        <div className="am-stamp" title={m.status}>
          <strong>{m.live ? "盯盘" : m.replay ? "回放" : "复盘"}</strong>
          <small>{m.stamp}</small>
        </div>
        {m.metrics.map((q) => (
          <div key={q.label} className="am-quote" data-color={q.warn ? "warn" : q.tone}>
            <small>{q.label}</small>
            <b key={q.text} data-tone={q.tone}>
              {q.text}
            </b>
            {q.trace && q.text !== "—" && <BandTrace label={q.label} values={q.trace} />}
          </div>
        ))}
        {ai && (
          <button type="button" className="am-ai" onClick={() => useAiDockState.getState().toggle()}>
            <Sparkles />问 AI
          </button>
        )}
      </div>
      <SynchronizedCharts>
        <div className="am-grid" ref={grid} style={{ "--rows": Math.ceil(m.panels.length / 6) } as React.CSSProperties}>
          {m.panels.map((lens, i) => (
            <Panel
              key={i}
              index={i}
              lens={lens}
              focus={focus}
              link={link}
              select={select}
              detail={detail}
              icon={icon?.(lens.id ?? "")}
              picked={picked}
              onFocus={change}
              choose={lens.points?.some((p) => p.day || p.minute != null) ? choose : undefined}
            />
          ))}
        </div>
      </SynchronizedCharts>
      <div className="am-foot">
        {focus != null && (
          <button type="button" onClick={() => change(null)}>
            恢复全局 <Minimize2 />
          </button>
        )}
        {picked && (
          <button type="button" onClick={() => setPicked(null)} aria-label="清除联动">
            {selected?.name ?? ("topic" in picked ? picked.topic : "")}
            <X />
          </button>
        )}
        {selected && (
          <button
            type="button"
            onClick={() => openStock(selected.code, { name: selected.name, date: m.day, themes: [...link.names] })}
          >
            个股档案 <ArrowUpRight />
          </button>
        )}
        {selected ? (
          <span>{[selected.code, ...link.names].join(" · ")}</span>
        ) : topic ? (
          <>
            <span>{topic.detail}</span>
            {topic.members.slice(0, 6).map((s) => (
              <button type="button" key={s.code} onClick={() => select({ stock: s })}>
                {s.name}
              </button>
            ))}
          </>
        ) : (
          <span>{picked ? "当前样本没有同名题材" : focus != null
            ? "点其他标题切换聚焦 · Esc 恢复全局"
            : "点标题聚焦 · 点题材或股票联动"}</span>
        )}
        <small title={m.status}>{m.live && m.stamp + " · "}{m.status || "— 表示读数缺失"}</small>
      </div>
    </div>
  );
}

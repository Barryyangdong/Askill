/**
 * 盯盘 · 题材那几块：全部题材（一级 / 二级，可排序）、题材成分股（「有地位」与其他两组）、自选题材、题材全览（自选的几个题材并排）。
 * 读数来自视图 shortline_watch_themes（WatchData 的 themes 一路）和它的 detail 动作；自选题材存服务端（shortline_watch_picks）。
 * 点题材名、个股名发出联动；成分股、题材全览跟着联动选中的题材换。都是已经发生的行情，不是推荐。
 */
import { useRevealRows } from "@/components/ui/useRevealRows";
import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Star, X } from "lucide-react";
import { StockLink } from "@/components/StockLink";
import { Num } from "@/components/ui/Num";
import { Panel } from "@/components/ui/Panel";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { SortTh } from "@/components/ui/SortTh";
import { nextSort, sortRows, type SortState } from "@/lib/tableSort";
import { isImeComposing } from "../../../../core/lib/hotkeys";
import { sealText } from "../watchBoard";
import type { MemberRow, ThemeStat } from "../watchTypes";
import { BoardTip, LiteMark, LinkFocusBar, ThemesFoot, ThemesPending, findTheme, useLinkFocus, NOT_IN_UNIVERSE } from "./panelBits";
import { PICKS_MAX, useThemeDetail, useThemePicks, type WatchThemes } from "./themesData";
import { ThemeTag, useWatchData, useWatchLink } from "./WatchData";

export const THEMES_EVERY_SEC = 30;
export const ALL_THEMES_CALIBER = "题材名单：一级是申万一级行业，二级是申万二级行业加上滤掉属性、风格类以后的概念板块（每天收盘后取一遍，盘中用上一交易日的名单）。"
  + "股数是名单里的成分股只数；涨停、跌停是此刻在涨停价、跌停价上的只数（不等于封死）；加权涨跌幅按流通市值加权，只算有今日报价的成分股，一只都没有流通市值时退成等权。"
  + "盘中跟全市场扫描约 30 秒一轮。已经发生的行情，不是推荐。";

type Level = "1" | "2";
const LEVELS: { key: Level; label: string }[] = [{ key: "2", label: "二级" }, { key: "1", label: "一级" }];
const sortValue = (t: ThemeStat, key: string) => (key === "name" ? t.name : key === "members" ? t.members : key === "up" ? t.limit_up : key === "down" ? t.limit_down : key === "grade" ? t.grade : t.pct);

/** 收藏星：加进 / 移出自选题材 */
export function PickStar({ code, name }: { code: string; name: string }) {
  const picked = useThemePicks(s => s.themes.some(t => t.code === code));
  const toggle = useThemePicks(s => s.toggle);
  return (
    <button type="button" className="wp-star inline-flex h-5 w-5 flex-none items-center justify-center rounded text-3 hover:text-1" aria-pressed={picked}
      aria-label={picked ? `把${name}移出自选题材` : `把${name}加进自选题材`} title={picked ? "移出自选题材" : "加进自选题材（自选题材、题材全览两个面板共用）"}
      onClick={() => toggle({ code, name })}>
      <Star size={12} strokeWidth={1.75} fill={picked ? "currentColor" : "none"} aria-hidden="true" />
    </button>
  );
}

// ---------------------------------------------------------------- 全部题材

export function AllThemesPanel({ themes }: { themes: WatchThemes }) {
  const [level, setLevel] = useState<Level>("2");
  const [sort, setSort] = useState<SortState | null>({ key: "up", dir: "desc" });
  const [q, setQ] = useState("");
  const focus = useLinkFocus(["theme"]);
  const hydrate = useThemePicks(s => s.hydrate);
  useEffect(() => { hydrate(); }, [hydrate]);
  const block = themes.view?.themes;
  const data = block?.data ?? null;
  const tip = <BoardTip label="全部题材的口径">{ALL_THEMES_CALIBER}</BoardTip>;
  const rows = useMemo(() => {
    if (!data) return [];
    const list = (level === "1" ? data.level1 : data.level2).filter(t => !q.trim() || t.name.includes(q.trim()));
    const sorted = sortRows(list, sort, sortValue);
    // 跟着联动：选中的题材置顶
    const hit = focus.stat ? sorted.filter(t => t.code === focus.stat!.code) : [];
    return [...hit, ...sorted.filter(t => !hit.includes(t))];
  }, [data, level, q, sort, focus.stat]);
  const peak = Math.max(1, ...rows.map(t => Math.abs(t.pct ?? 0)));
  const onSort = (k: string, first?: "asc" | "desc") => setSort(s => nextSort(s, k, first));
  // 二级题材有近千个：先画前一批，滚到底再接着画（开看板不再被这一张表拖住）
  const { limit, tail } = useRevealRows(rows.length);
  const actions = <span className="watch-board-actions"><SegmentedToggle value={level} options={LEVELS} onChange={setLevel} label="题材级别" />{tip}</span>;
  if (!data) return <Panel title="全部题材" actions={tip} dense><ThemesPending themes={themes} block={block} what="全部题材" /></Panel>;
  const total = level === "1" ? data.total.level1 : data.total.level2;
  return (
    <Panel title="全部题材" dense actions={actions}
      meta={<span className="num">{data.date} · {level === "1" ? "一级" : "二级"} {total} 个{data.truncated && level === "2" ? `，列出 ${data.level2.length} 个` : ""}<LiteMark on={data.lite} /></span>}>
      <div className="wp-col">
        <div className="wp-tools">
          <input className="wp-select" style={{ width: 120 }} aria-label="按名称找题材" placeholder="找题材" value={q} onChange={e => setQ(e.target.value)} />
          {data.lite && <span className="wp-sub">回放的精简帧：只留了一部分题材，没有股数</span>}
        </div>
        <LinkFocusBar focus={{ ...focus, active: focus.active && focus.kind === "theme" && !focus.stat }} what="全部题材" />
        <div className="wp-scroll">
          <table className="wp-table" aria-label={`${level === "1" ? "一级" : "二级"}题材`}>
            <thead><tr>
              <th className="no" aria-label="自选" />
              <SortTh label="题材" k="name" sort={sort} onSort={onSort} firstDir="asc" className="name" />
              <SortTh label="股数" k="members" sort={sort} onSort={onSort} right className="w-[56px]" />
              <SortTh label="涨停" k="up" sort={sort} onSort={onSort} right className="w-[56px]" />
              <SortTh label="跌停" k="down" sort={sort} onSort={onSort} right className="w-[56px]" />
              <SortTh label="加权涨跌" k="pct" sort={sort} onSort={onSort} right className="w-[84px]" />
            </tr></thead>
            <tbody>
              {rows.slice(0, limit).map(t => <tr key={t.code} data-picked={focus.stat?.code === t.code ? "true" : undefined}>
                <td className="no"><PickStar code={t.code} name={t.name} /></td>
                <td className="name" title={`${t.name}${t.parent_name ? ` · 属于${t.parent_name}` : ""}${t.cross ? " · 跨行业" : ""} · ${t.grade_label}`}><ThemeTag tag={t.name} /></td>
                <td className="r num text-2">{data.lite ? "—" : t.members}</td>
                <td className="r"><Num value={t.limit_up} digits={0} colorBy={t.limit_up ? "up" : "none"} /></td>
                <td className="r"><Num value={t.limit_down} digits={0} colorBy={t.limit_down ? "down" : "none"} /></td>
                <td className="r wd-weight">
                  {t.pct != null && <i aria-hidden="true" style={{ width: 100 * Math.abs(t.pct) / peak + "%", background: t.pct >= 0 ? "hsl(var(--up))" : "hsl(var(--down))" }} />}
                  <Num value={t.pct} unit="%" signed colorBy="sign" />
                </td>
              </tr>)}
              {tail(6)}
              {!rows.length && <tr><td colSpan={6} className="wp-empty">{q ? `没有名字里带「${q}」的题材。` : "这一级没有题材。"}</td></tr>}
            </tbody>
          </table>
        </div>
        <ThemesFoot themes={themes} block={block} every={THEMES_EVERY_SEC} />
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------- 题材成分股

export const MEMBERS_CALIBER = "成分股取自题材名单（腾讯板块成分股），报价取全市场扫描。「有地位」按固定规则：今日涨停的成分股按连板数高、同高度首封早排，第 1 个是龙一、第 2 个是龙二；今日涨幅第一且不是龙一的是领涨；"
  + "另有事实标签：题材内最高板、近 10 日涨停次数最多、今日首封最早、今日涨幅第一。一只涨停都没有的题材没有龙一、龙二。总市值是名单快照里的总市值按现价折算的估算。都是已经发生的事，不是推荐。";

function MemberRows({ rows, label, facts }: { rows: MemberRow[]; label: string; facts?: boolean }) {
  // 大题材的「其他」有几百只：先画前一批，滚到底再接着画
  const { limit, tail } = useRevealRows(rows.length);
  if (!rows.length) return null;
  return <>
    <tr className="wp-group"><td colSpan={5}>{label} <span className="num">{rows.length}</span> 只</td></tr>
    {rows.slice(0, limit).map(m => <tr key={m.code}>
      <td className="name wp-member" title={`${m.name} ${m.code}${m.facts.length ? ` · ${m.facts.join("、")}` : ""}`}>
        <span className="wp-member-line"><StockLink code={m.code} name={m.name} meta={{ boards: m.boards }} />
          {m.roles.map(r => <span key={r} className="wp-role" data-role={r}>{r}</span>)}</span>
        {facts && m.facts.length > 0 && <span className="wp-fact wp-member-line">{m.facts.join(" · ")}</span>}
      </td>
      <td className="r"><Num value={m.pct} unit="%" signed colorBy="sign" /></td>
      <td className="r num text-2 opt">{m.price == null ? "—" : m.price.toFixed(2)}</td>
      <td className="r num text-2">{m.limit === "up" ? (m.board_label ?? (m.boards >= 2 ? `${m.boards}板` : "首板")) : m.limit === "down" ? <span className="text-down">跌停</span> : ""}{m.limit === "up" && m.first_seal ? <span className="wp-sub"> {sealText(m.first_seal)}</span> : null}</td>
      <td className="r opt"><Num value={m.amount_yuan} scale="auto" digits={1} className="text-2" /></td>
    </tr>)}
    {tail(5)}
  </>;
}

/** 没选题材时显示哪个：涨停家数最多的二级题材 */
const defaultTheme = (themes: WatchThemes): ThemeStat | null =>
  [...(themes.view?.themes?.data?.level2 ?? [])].sort((a, b) => b.limit_up - a.limit_up || (b.pct ?? -99) - (a.pct ?? -99))[0] ?? null;

export function MembersPanel({ themes }: { themes: WatchThemes }) {
  const link = useWatchLink();
  const d = useWatchData();
  const [own, setOwn] = useState<string | null>(null);
  const linked = link.group || link.deck ? link.selection.theme : null;
  const linkedStat = findTheme(themes.view, linked);
  const ownStat = own ? [...(themes.view?.themes?.data?.level2 ?? []), ...(themes.view?.themes?.data?.level1 ?? [])].find(t => t.code === own) ?? null : null;
  const stat = linked ? linkedStat : ownStat ?? defaultTheme(themes);
  const detail = useThemeDetail(stat?.code ?? null, Boolean(stat), d.mode === "live", d.replay);
  const tip = <BoardTip label="题材成分股的口径">{MEMBERS_CALIBER}</BoardTip>;
  const options = themes.view?.themes?.data?.level2.slice(0, 60) ?? [];
  const picker = !linked && options.length > 0 && (
    <select className="wp-select" aria-label="看哪个题材的成分股" value={stat?.code ?? ""} onChange={e => setOwn(e.target.value || null)}>
      {options.map(t => <option key={t.code} value={t.code}>{t.name}（涨停 {t.limit_up}）</option>)}
    </select>
  );
  const head = (
    <div className="wp-tools">
      {linked ? <span className="text-caption text-2">{link.deck ? "本页" : "联动 " + link.group} · <b className="text-1">{linked}</b></span> : picker}
      {stat && <span className="num text-caption text-3">加权 <Num value={stat.pct} unit="%" signed colorBy="sign" /> · 涨停 <span className="text-up">{stat.limit_up}</span> · 跌停 {stat.limit_down} · {stat.grade_label}</span>}
    </div>
  );
  let body;
  if (linked && !linkedStat) body = <p className="wp-empty" role="status">{themes.view ? NOT_IN_UNIVERSE(linked) : "题材名单还没取到。"}。</p>;
  else if (!stat) body = <ThemesPending themes={themes} block={themes.view?.themes} what="题材名单" />;
  else if (detail.error) body = <p className="wp-empty" role="alert">「{stat.name}」的成分股没取到：{detail.error}</p>;
  else if (!detail.data) body = <p className="wp-empty" role="status">在取「{stat.name}」的成分股…</p>;
  else if (!detail.data.members) body = <p className="wp-empty" role="status">「{stat.name}」的成分股没取到：{detail.data.members_reason ?? "原因不明"}</p>;
  else {
    const m = detail.data.members;
    const others = [...m.others].sort((a, b) => (b.pct ?? -99) - (a.pct ?? -99));
    body = (
      <div className="wp-scroll wp-members">
        <table className="wp-table" aria-label={`${stat.name}的成分股`}>
          <thead><tr><th className="name">名称</th><th className="r w-[72px]">涨幅</th><th className="r w-[64px] opt">现价</th><th className="r w-[92px]">涨停</th><th className="r w-[64px] opt">成交额</th></tr></thead>
          <tbody>
            <MemberRows rows={m.ranked} label="有地位" facts />
            {!m.ranked.length && <tr className="wp-group"><td colSpan={5}>有地位 0 只：这个题材今天还没有涨停的成分股，也没有事实标签</td></tr>}
            <MemberRows rows={others} label="其他" />
          </tbody>
        </table>
        {m.recent_reason && <p className="wp-note" role="status">{m.recent_reason}</p>}
      </div>
    );
  }
  return (
    <Panel title="题材成分股" dense actions={tip} meta={detail.data ? <span className="num">{detail.data.name} · 取到报价 {detail.data.members?.priced ?? 0}/{detail.data.members?.total ?? 0} 只</span> : undefined}>
      <div className="wp-col">{head}{body}<p className="watch-board-foot">{linked ? "跟着联动选中的题材换；" : "没选题材时显示涨停家数最多的二级题材；"}{d.replay ? "按当时留存的题材名单，行情仅含当时记录的天梯与龙头。" : "交易时段约每 30 秒重取一次。"}</p></div>
    </Panel>
  );
}

// ---------------------------------------------------------------- 自选题材

function useAllStats(themes: WatchThemes): Map<string, ThemeStat> {
  const data = themes.view?.themes?.data;
  return useMemo(() => new Map([...(data?.level1 ?? []), ...(data?.level2 ?? [])].map(t => [t.code, t])), [data]);
}

/** 加一个自选题材：按名字找（全部一级、二级） */
function PickAdder({ themes }: { themes: WatchThemes }) {
  const [q, setQ] = useState("");
  const toggle = useThemePicks(s => s.toggle);
  const picked = useThemePicks(s => s.themes);
  const data = themes.view?.themes?.data;
  const hits = q.trim() && data ? [...data.level2, ...data.level1].filter(t => t.name.includes(q.trim()) && !picked.some(p => p.code === t.code)).slice(0, 8) : [];
  return (
    <span className="relative inline-flex">
      <input className="wp-select" style={{ width: 132 }} aria-label="加自选题材：输入题材名" placeholder="输入题材名添加" value={q} onChange={e => setQ(e.target.value)}
        onKeyDown={e => { if (isImeComposing(e)) return; if (e.key === "Enter" && hits[0]) { toggle({ code: hits[0].code, name: hits[0].name }); setQ(""); } }} />
      {hits.length > 0 && <ul className="floating absolute left-0 top-7 z-20 w-56 rounded border border-line bg-[hsl(var(--bg-2))] py-1 text-caption" role="listbox" aria-label="找到的题材">
        {hits.map(t => <li key={t.code}><button type="button" className="flex w-full justify-between px-2 py-1 text-left text-1 hover:bg-[hsl(var(--bg-3))]"
          onClick={() => { toggle({ code: t.code, name: t.name }); setQ(""); }}><span>{t.name}</span><span className="text-3">{t.level === 1 ? "一级" : "二级"}</span></button></li>)}
      </ul>}
    </span>
  );
}

export function WatchThemesPanel({ themes }: { themes: WatchThemes }) {
  const s = useThemePicks();
  useEffect(() => { s.hydrate(); }, [s.hydrate]);
  const stats = useAllStats(themes);
  const focus = useLinkFocus(["theme"]);
  const tools = (
    <div className="wp-tools">
      <PickAdder themes={themes} />
      <span className="num text-caption text-3 ml-auto">{s.themes.length}/{PICKS_MAX} 个 · 存在本机服务，换浏览器也在</span>
    </div>
  );
  return (
    <Panel title="自选题材" dense actions={<BoardTip label="自选题材的口径">{ALL_THEMES_CALIBER}自选题材的清单{"存在本机服务里"}（自选题材、题材全览两个面板共用），只存题材代码和名字。</BoardTip>}>
      <div className="wp-col">
        {tools}
        {s.error && <p className="wp-note text-warn" role="alert">{s.error}</p>}
        <div className="wp-scroll">
          {!s.loaded ? <p className="wp-empty" role="status">在取自选题材…</p> : !s.themes.length ? <p className="wp-empty">还没有自选题材。在上面输入题材名，或在「全部题材」里点 ☆。</p> : (
            <table className="wp-table" aria-label="自选题材">
              <thead><tr><th className="name">题材</th><th className="r w-[76px]">加权涨跌</th><th className="r w-[44px]">涨停</th><th className="r w-[44px]">跌停</th><th className="r w-[44px]">等级</th><th className="w-[64px]" aria-label="排序和移除" /></tr></thead>
              <tbody>
                {s.themes.map((p, i) => {
                  const t = stats.get(p.code);
                  return <tr key={p.code} data-picked={focus.stat?.code === p.code ? "true" : undefined}>
                    <td className="name"><ThemeTag tag={t?.name ?? p.name} /></td>
                    {t ? <>
                      <td className="r"><Num value={t.pct} unit="%" signed colorBy="sign" /></td>
                      <td className="r"><Num value={t.limit_up} digits={0} colorBy={t.limit_up ? "up" : "none"} /></td>
                      <td className="r"><Num value={t.limit_down} digits={0} colorBy={t.limit_down ? "down" : "none"} /></td>
                      <td className="r text-caption text-2" title={`等级 ${t.grade}`}>{t.grade_label}</td>
                    </> : <td colSpan={4} className="text-caption text-3">{themes.view ? "这一轮读数里没有它（名单换了或回放帧没留）" : "读数还没取到"}</td>}
                    <td className="r">
                      <span className="inline-flex gap-0.5">
                        <button type="button" className="inline-flex h-5 w-5 items-center justify-center text-3 hover:text-1 disabled:opacity-30" disabled={i === 0} aria-label={`把${p.name}往上挪`} onClick={() => s.move(p.code, -1)}><ArrowUp size={12} aria-hidden="true" /></button>
                        <button type="button" className="inline-flex h-5 w-5 items-center justify-center text-3 hover:text-1 disabled:opacity-30" disabled={i === s.themes.length - 1} aria-label={`把${p.name}往下挪`} onClick={() => s.move(p.code, 1)}><ArrowDown size={12} aria-hidden="true" /></button>
                        <button type="button" className="inline-flex h-5 w-5 items-center justify-center text-3 hover:text-1" aria-label={`移出${p.name}`} onClick={() => s.remove(p.code)}><X size={12} aria-hidden="true" /></button>
                      </span>
                    </td>
                  </tr>;
                })}
              </tbody>
            </table>
          )}
        </div>
        <ThemesFoot themes={themes} block={themes.view?.themes} every={THEMES_EVERY_SEC} />
      </div>
    </Panel>
  );
}

// ---------------------------------------------------------------- 题材全览

export const OVERVIEW_MAX = 8;
export const OVERVIEW_ROWS = 12;
/** 还没有自选题材时先并排涨停家数最多的几个二级题材 */
export const OVERVIEW_FALLBACK = 6;

function OverviewColumn({ code, name, stat, linked, tag }: { code: string; name: string; stat: ThemeStat | null; linked?: boolean; tag?: string }) {
  const d = useWatchData();
  const replay = d.mode === "replay";
  // 回放时不取成分股：逐只报价不留帧，拿此刻的报价冒充回放那一刻不对
  const detail = useThemeDetail(code, !replay, true);
  const members = detail.data?.members ? [...detail.data.members.ranked, ...detail.data.members.others].sort((a, b) => (b.pct ?? -99) - (a.pct ?? -99)) : null;
  return (
    <section aria-label={name} style={replay && stat?.pct != null ? {
      backgroundColor: `hsl(var(--${stat.pct >= 0 ? "up" : "down"}) / ${Math.min(.27, Math.abs(stat.pct) * .035)})`,
    } : undefined}>
      <header>
        <p className="flex items-baseline gap-1.5 truncate text-body font-semibold text-1"><ThemeTag tag={stat?.name ?? name} />{linked && <span className="wp-sub font-normal">联动</span>}{tag && <span className="wp-sub font-normal">{tag}</span>}</p>
        <p className="num text-caption text-3">{stat ? <>加权 <Num value={stat.pct} unit="%" signed colorBy="sign" /> · 涨停 <span className="text-up">{stat.limit_up}</span> · 跌停 <span className={stat.limit_down ? "text-down" : undefined}>{stat.limit_down}</span></> : "读数里没有它"}</p>
      </header>
      {replay ? null
        : detail.error ? <p className="wp-note" role="alert">成分股没取到：{detail.error}</p>
        : !detail.data ? <p className="wp-note" role="status">在取成分股…</p>
        : !members ? <p className="wp-note">成分股没取到：{detail.data.members_reason ?? "原因不明"}</p>
        : <ol aria-label={`${name}成分股按涨幅`}>
            {members.slice(0, OVERVIEW_ROWS).map(m => <li key={m.code}>
              <span className="min-w-0 truncate"><StockLink code={m.code} name={m.name} />{m.roles[0] && <span className="wp-role" data-role={m.roles[0]}>{m.roles[0]}</span>}</span>
              <Num value={m.pct} unit="%" signed colorBy="sign" />
            </li>)}
            {members.length > OVERVIEW_ROWS && <li className="text-caption text-3"><span>另有 <span className="num">{members.length - OVERVIEW_ROWS}</span> 只</span><span /></li>}
          </ol>}
    </section>
  );
}

export function ThemeOverviewPanel({ themes }: { themes: WatchThemes }) {
  const replay = useWatchData().mode === "replay";
  const s = useThemePicks();
  useEffect(() => { s.hydrate(); }, [s.hydrate]);
  const stats = useAllStats(themes);
  const focus = useLinkFocus(["theme"]);
  // 联动选中的题材不在自选里时排在最前面（标「联动」）
  const extra = focus.stat && !s.themes.some(p => p.code === focus.stat!.code) ? focus.stat : null;
  const picked = [...(extra ? [{ code: extra.code, name: extra.name, linked: true }] : []), ...s.themes.map(p => ({ ...p, linked: false }))].slice(0, OVERVIEW_MAX);
  // 还没有自选题材：先并排涨停家数最多的几个二级题材（标「涨停最多」），加了自选就换成自选
  const fallback = !s.themes.length ? [...(themes.view?.themes?.data?.level2 ?? [])].filter(t => t.limit_up > 0 && t.code !== extra?.code)
    .sort((a, b) => b.limit_up - a.limit_up || (b.pct ?? -99) - (a.pct ?? -99)).slice(0, OVERVIEW_FALLBACK - picked.length).map(t => ({ code: t.code, name: t.name, linked: false, top: true })) : [];
  const cols: { code: string; name: string; linked: boolean; top?: boolean }[] = [...picked, ...fallback];
  return (
    <Panel title="题材全览" dense actions={<BoardTip label="题材全览的口径">自选题材（最多并排 {OVERVIEW_MAX} 个）各一格（还没有自选题材时先排涨停家数最多的 {OVERVIEW_FALLBACK} 个二级题材）：加权涨跌、涨停跌停家数，下面是成分股按此刻涨幅排的前 {OVERVIEW_ROWS} 只。联动选中的题材不在自选里时排在最前面。{ALL_THEMES_CALIBER}</BoardTip>}
      meta={<span className="num">并排 {cols.length} 个{s.themes.length > OVERVIEW_MAX ? `（自选 ${s.themes.length} 个，只排前 ${OVERVIEW_MAX} 个）` : fallback.length ? " · 还没有自选题材，先排涨停最多的" : ""}</span>}>
      <div className="wp-col">
        {focus.active && focus.reason && <LinkFocusBar focus={focus} what="题材全览" />}
        {!s.loaded ? <p className="wp-empty" role="status">在取自选题材…</p>
          : !cols.length ? <div className="wp-empty"><p>{themes.view ? "还没有自选题材，今天也还没有涨停的题材。" : "还没有自选题材。"}</p><p className="mt-1 text-caption">在「自选题材」面板里输入题材名添加，或在「全部题材」里点 ☆；也可以在别的面板点一个题材，这里跟着联动显示。</p></div>
          : <>
              {replay && <p className="wp-note" role="status">回放仅保留题材读数，未记录逐股报价。</p>}
              <div className={replay ? "wp-overview wd-tiles" : "wp-overview"}>{cols.map(c => <OverviewColumn key={c.code} code={c.code} name={c.name} stat={stats.get(c.code) ?? null} linked={c.linked} tag={c.top ? "涨停最多" : undefined} />)}</div>
            </>}
      </div>
    </Panel>
  );
}

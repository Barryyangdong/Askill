/**
 * 模式首屏 /modes：
 * 1. 我的模式：有就一张横条卡一个（今天的一句话结论 + 实跑记录一行）；没有就问「你平时怎么做短线？」，
 *    选一个打法看体检结果（每笔数字照实，五档行情拆开），主按钮把它定成我的模式（进三步向导）。
 * 2. 内置模式：标题旁「观察中」（六条门槛哪个都没全过；门槛逐条在 ⓘ 里）。每个按收盘出手的内置模式一张卡：
 *    今天的计划、实跑记录一行；打法目录里有长历史的再加历史回测一行、门槛过了几条、没过的那几条和固定说明；
 *    要分钟数据、目录里没有的（乌江望月 · 收盘版）写明多年回测算不了。盘中按分钟出手的（盘中版）只在页脚留入口。
 * 3. 页脚一行「高级」。
 * 体检数字来自随包发布的打法目录（modeCatalog.json），由程序离线算出，不经过 AI。
 */
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { PageHeader } from "@/components/ui/PageHeader";
import { Button } from "@/components/ui/Button";
import { Notice } from "@/components/ui/Notice";
import { InfoButton } from "@/components/ui/InfoButton";
import { cn } from "@/lib/utils";
import { catalogQuery, modesHomeQuery } from "./api";
import { checkup, costLine, FEW_DAYS, md, NO_AI, pct, regimeNames, STATEMENT, tone, yearsBetween, type PerTradeSummary } from "./model";
import type { CatalogArchetype, CatalogShowcase, HomeEntry, HomeView, ModeCatalog } from "./types";
import "./modes.css";

export function ModesHome() {
  const home = useQuery(modesHomeQuery());
  const catalog = useQuery(catalogQuery());
  const navigate = useNavigate();
  const [picked, setPicked] = useState<string | null>(null);
  const pick = (key: string) => setPicked(key);
  // 旧链接指向已下线的内置模式：模式页跳回这里，带着后端那句原话
  const location = useLocation();
  const [notice, setNotice] = useState<string | null>(() => (location.state as { retired?: unknown } | null)?.retired as string ?? null);
  return <ModesHomeView notice={notice} onDismiss={() => setNotice(null)} home={home.data ?? null} homeError={home.error ? errText(home.error) : null}
    catalog={catalog.data ?? null} catalogError={catalog.error ? errText(catalog.error) : null}
    picked={picked} onPick={pick} onAdopt={(key, more) => navigate(`/modes/new?a=${encodeURIComponent(key)}${more ? "&more=1" : ""}`)} />;
}

export const errText = (e: unknown): string => e instanceof Error ? e.message : String(e);
/** 保存（定我的模式）失败时的一句话 */
export const saveErrText = errText;

/** 首屏（展示，不取数；测试直接给数据） */
export function ModesHomeView({ notice = null, onDismiss, home, homeError, catalog, catalogError, picked, onPick, onAdopt }: {
  /** 顶上一条能关掉的轻提示（旧链接指向已下线的模式时，后端的原话） */
  notice?: string | null; onDismiss?: () => void;
  home: HomeView | null; homeError: string | null;
  catalog: ModeCatalog | null; catalogError: string | null;
  picked: string | null; onPick: (key: string) => void;
  /** more = 进向导第 1 步并展开「再挑一挑」 */
  onAdopt: (key: string, more?: boolean) => void;
}) {
  const mine = home?.mine ?? [];
  const cards = (home?.showcase ?? []).map((e) => ({ entry: e, history: showcaseHistory(e, catalog) }));
  const shown = cards.filter((c) => c.entry.kind !== "intraday");
  const intraday = cards.filter((c) => c.entry.kind === "intraday").map((c) => c.entry);
  const gates = catalog?.showcase.find((s) => s.gates?.length)?.gates ?? [];
  const passed = shown.some((c) => c.history?.status === "passed");
  return <div className="modes-page">
    <PageHeader title="模式" />
    {notice && <div role="status" className="modes-notice">
      <span>{notice}</span>
      {onDismiss && <button type="button" className="modes-quiet-link" onClick={onDismiss}>知道了</button>}
    </div>}
    {homeError && <Notice tone="error" role="alert">模式没读到：{homeError}</Notice>}
    {!home && !homeError && <p role="status" className="text-caption text-3">正在读取…</p>}
    {home && (mine.length
      ? <MineList entries={mine} />
      : <Archetypes catalog={catalog} error={catalogError} picked={picked} onPick={onPick} onAdopt={onAdopt} />)}
    {shown.length > 0 && <section className="modes-section" aria-label="内置模式" data-tour="mode-showcase">
      <div className="modes-builtin-head">
        <h2 className="modes-h2">内置模式</h2>
        {!passed && <span className="modes-watch-tag">观察中</span>}
        {gates.length > 0 && <InfoButton label="六条门槛" described>
          <p>内置模式要在 2022 年以来的历史上同时过这六条，才标「过关」：</p>
          <ol className="modes-gate-list">{gates.map((g) => <li key={g.key}>{g.label}</li>)}</ol>
        </InfoButton>}
      </div>
      {!passed && <p className="modes-sub">还没有哪个内置模式过了我们自己定的六条门槛，下面这几个每天收盘后照常记计划，看实跑记录说话。</p>}
      <div className="modes-cards">
        {shown.map((c) => <ShowcaseCard key={c.entry.id} entry={c.entry} history={c.history} />)}
      </div>
    </section>}
    <footer className="modes-foot">
      <Link to="/modes/advanced" className="modes-quiet-link">高级：战法库与规则编辑器</Link>
      {intraday.length > 0 && <span>盘中按分钟出手的：{intraday.map((e, i) => <span key={e.id}>{i > 0 && "、"}<Link to={`/modes?m=${encodeURIComponent(e.id)}`} className="modes-quiet-link">{e.name}</Link></span>)}</span>}
      <span>{NO_AI} · {STATEMENT}</span>
    </footer>
  </div>;
}

/** 打法目录里这个内置模式的长历史回测（按名字和版本对；升了版、目录还没重算的不算） */
export function showcaseHistory(e: HomeEntry, catalog: ModeCatalog | null): CatalogShowcase | null {
  if (e.kind !== "showcase" || !catalog) return null;
  return catalog.showcase.find((s) => s.name === e.name && s.version === e.version) ?? null;
}

// ---------------------------------------------------------------- 我的模式

/** 计划对哪天生效的前缀：「12-21」；日历算不出生效日时写「12-18 收盘后记下」。不写「明天」（周末、节假日会错） */
const planDay = (t: NonNullable<HomeEntry["today"]>): string => t.for_day ? md(t.for_day) : `${md(t.day)} 收盘后记下`;

/** 内置模式卡片上的一句：「12-21：休息（行情中性）」 */
function todayText(e: HomeEntry): string {
  if (!e.today) return e.today_note ?? "还没有计划";
  return `${planDay(e.today)}：${e.today.text}`;
}

/** 我的模式横条中间那句：有计划时「12-21 看 3 只」「12-21 休息」，没有时用后端那一句 */
export function mineToday(e: HomeEntry): string {
  if (!e.today) return e.today_note ?? "还没有计划";
  const n = /(\d+) 只/.exec(e.today.text)?.[1];
  const verdict = e.today.action === "trade" ? (n ? `看 ${n} 只` : "可以出手") : "休息";
  return `${planDay(e.today)}${e.today.for_day ? " " : "："}${verdict}`;
}

function MineList({ entries }: { entries: HomeEntry[] }) {
  const navigate = useNavigate();
  // 本机我的模式个数不限，可以同时记几个放在一起对照
  return <section className="modes-section" aria-label="我的模式" data-tour="mode-examples">
    <div className="modes-mine-head">
      <h2 className="modes-h2">我的模式</h2>
      <div>
        <Button size="sm" onClick={() => navigate("/modes/new")}>再定一个</Button>
      </div>
    </div>
    <div className="modes-bars">
      {entries.map((e) => {
        const r = e.record;
        return <Link key={e.id} to={`/modes?m=${encodeURIComponent(e.id)}`} className="modes-bar">
          <span className="modes-bar-name">{e.name}<span className="text-3"> · 第 {e.version} 版</span></span>
          <strong className={cn("modes-bar-today", e.today?.action === "trade" && "is-trade")}>{mineToday(e)}{e.today?.preview && <span className="modes-few-tag">预演</span>}</strong>
          {r?.status === "recording" && r.start ? <span className="modes-bar-record num">实跑第 {r.trading_days} 天 · 累计 <b className={tone(r.return_pct)}>{pct(r.return_pct)}</b></span>
            : r?.note && r.note !== mineToday(e) ? <span className="modes-bar-record">{r.note}</span> : null}
        </Link>;
      })}
    </div>
  </section>;
}

// ---------------------------------------------------------------- 打法与体检

function Archetypes({ catalog, error, picked, onPick, onAdopt }: {
  catalog: ModeCatalog | null; error: string | null; picked: string | null; onPick: (key: string) => void; onAdopt: (key: string, more?: boolean) => void;
}) {
  const archetype = catalog?.archetypes.find((a) => a.key === picked) ?? null;
  return <section className="modes-section" aria-label="定我的模式" data-tour="mode-examples">
    <h2 className="modes-question">你平时怎么做短线？</h2>
    <p className="modes-sub">选一种最像你的。程序按它的规矩一笔不差地照做，把结果摆给你看。</p>
    {error && <Notice tone="error">{error}</Notice>}
    {!catalog && !error && <p role="status" className="text-caption text-3">正在读取打法…</p>}
    {catalog && <div className="modes-arch-grid" role="radiogroup" aria-label="打法">
      {catalog.archetypes.map((a) => <button key={a.key} type="button" role="radio" aria-checked={a.key === picked}
        className="modes-arch" onClick={() => onPick(a.key)}>
        <span className="modes-arch-top"><strong>{a.label}</strong><small className="num">每天都做 平均每笔 <b className={tone(a.baseline.all.avg_pct)}>{pct(a.baseline.all.avg_pct)}</b></small></span>
        <span>{a.blurb}</span>
      </button>)}
    </div>}
    {archetype && catalog && <CheckupView key={archetype.key} archetype={archetype} catalog={catalog} onAdopt={(more) => onAdopt(archetype.key, more)} />}
  </section>;
}

function Stat({ label, value, className }: { label: string; value: string; className?: string }) {
  return <div className="modes-stat"><span>{label}</span><b className={cn("num", className)}>{value}</b></div>;
}

function PerTradeBlock({ title, rule, s, few }: { title: string; rule: string; s: PerTradeSummary; few: boolean }) {
  return <div className="modes-block">
    <h4>{title}</h4>
    <p className="modes-block-rule">{rule}</p>
    <div className="modes-stats">
      <Stat label="平均每笔" value={pct(s.avg_pct)} className={tone(s.avg_pct)} />
      <Stat label="赚钱的笔数占比" value={s.win_rate === null ? "—" : `${s.win_rate.toFixed(1)}%`} />
      <Stat label="出手天数" value={`${s.days} 天`} />
    </div>
    {few && <p className="modes-few">样本少，结论还不能当真</p>}
  </div>;
}

/** 体检结果出来时把视线带过去：滚到能看见为止（已经看得见就不动），不喜欢动效的直接跳 */
function useRevealOnMount<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof el.scrollIntoView !== "function") return;
    const still = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    el.scrollIntoView({ block: "nearest", behavior: still ? "auto" : "smooth" });
  }, []);
  return ref;
}

export function CheckupView({ archetype, catalog, onAdopt }: { archetype: CatalogArchetype; catalog: ModeCatalog; onAdopt: (more?: boolean) => void }) {
  const c = checkup(archetype);
  const ref = useRevealOnMount<HTMLDivElement>();
  return <div ref={ref} className="modes-checkup" aria-label="体检结果">
    <p className="modes-kicker">{archetype.label} · 体检结果</p>
    <p className="modes-hero">{c.headline}</p>
    <p className="modes-sub num">{c.range.first} 至 {c.range.last} · 最多同时拿 {archetype.baseline.choice.max_hold} 只、每只 {Math.round(archetype.baseline.choice.weight * 10)} 成、按打法原来的卖法 · {costLine(catalog)}</p>
    <div className="modes-pair">
      <PerTradeBlock title="每天都做" rule={archetype.rule} s={c.everyDay} few={c.everyDay.days < FEW_DAYS} />
      {c.picky
        ? <PerTradeBlock title="挑行情做" rule={`只算落在${regimeNames(c.picky.regimes)}的那些笔（行情冷热看选出这只票那天收盘）`} s={c.picky.summary} few={c.picky.summary.days < FEW_DAYS} />
        : <div className="modes-block"><h4>挑行情做</h4><p className="modes-block-rule">{c.loses ? `过去 ${c.years} 年，冰点到高潮每一档平均每笔都是亏的，挑哪一档都没有赚过。` : "没有哪一档单独看是赚的。"}</p></div>}
    </div>
    <table className="modes-table" aria-label="按行情冷热拆开">
      <thead><tr><th scope="col">行情冷热</th><th scope="col">出手天数</th><th scope="col">赚钱的笔数占比</th><th scope="col">平均每笔</th></tr></thead>
      <tbody>{c.byRegime.map((r) => <tr key={r.label}>
        <th scope="row">{r.label}</th>
        <td className="num">{r.days} 天{r.few && <span className="modes-few-tag">样本少</span>}</td>
        <td className="num">{r.win_rate === null ? "没有成交" : `${r.win_rate.toFixed(1)}%`}</td>
        <td className={cn("num", tone(r.avg_pct))}>{r.avg_pct === null ? "—" : pct(r.avg_pct)}</td>
      </tr>)}</tbody>
    </table>
    <p className="modes-note">行情冷热：{catalog.regimes.map((r) => `${r.label} ${r.rule.replace(/^情绪指数/, "")}`).join("；")}。{STATEMENT}。</p>
    {c.picky
      ? <div className="modes-actions"><Button variant="primary" onClick={() => onAdopt()}>只在这几档做，定成我的模式</Button></div>
      : <div className="modes-actions">
        <Button variant="primary" onClick={() => onAdopt(true)}>加筛选再看</Button>
        <button type="button" className="modes-quiet-link" onClick={() => onAdopt()}>照样定下来</button>
      </div>}
  </div>;
}

// ---------------------------------------------------------------- 内置模式

/** 「5 年回测 2022-01 至 2026-12」：年数按目录区间算 */
export const historySpan = (h: CatalogShowcase): string => `${yearsBetween(h.stats.first, h.stats.last)} 年回测 ${h.stats.first.slice(0, 7)} 至 ${h.stats.last.slice(0, 7)}`;
/** 「六条门槛过了 5 条，没过：最大回撤不超过 20%（27.8%，从 2023 年 2 月到 2024 年 1 月）」；全过是「六条门槛都过了」 */
export function gatesLine(h: CatalogShowcase): string | null {
  if (!h.gates?.length) return null;
  const miss = h.gates.filter((g) => !g.pass);
  const all = h.gates.length === 6 ? "六条" : `${h.gates.length} 条`;
  if (!miss.length) return `${all}门槛都过了`;
  return `${all}门槛过了 ${h.gates.length - miss.length} 条，没过：${miss.map((g) => `${g.label}（${g.detail}）`).join("；")}`;
}

function ShowcaseCard({ entry: e, history: h }: { entry: HomeEntry; history: CatalogShowcase | null }) {
  const r = e.record;
  const recording = r?.status === "recording" && !!r.start;
  return <Link to={`/modes?m=${encodeURIComponent(e.id)}`} className="modes-card">
    <span className="modes-card-name">{e.name}</span>
    {e.description && <span className="modes-card-desc">{e.description}</span>}
    {e.today && <strong className={cn("modes-card-today", e.today.action === "trade" && "is-trade")}>{todayText(e)}</strong>}
    <span className="modes-card-record num">{recording
      ? <>实跑第 {r!.trading_days} 天 · 累计 <b className={tone(r!.return_pct)}>{pct(r!.return_pct)}</b>{r!.trading_days < 20 && " · 刚开始记"}</>
      : "实跑记录从第一个收盘日起记"}</span>
    {h
      ? <>
        <span className="modes-card-record num">{historySpan(h)}：累计 <b className={tone(h.stats.total_pct)}>{pct(h.stats.total_pct)}</b>，同期上证 <b className={tone(h.stats.benchmark_pct)}>{pct(h.stats.benchmark_pct)}</b>，最大回撤 {h.stats.max_dd_pct.toFixed(2)}%{h.status === "passed" && <span className="modes-pass-tag">过关</span>}</span>
        {gatesLine(h) && <span className="modes-card-record num">{gatesLine(h)}</span>}
        {h.disclosure && <span className="modes-card-more">{h.disclosure}</span>}
      </>
      : <span className="modes-card-record">要用到分钟数据，多年回测算不了，只看实跑记录</span>}
  </Link>;
}

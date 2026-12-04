// 游资板块各栏目共用的小件：标签、色块面板、带数字和股票名的句子、模拟视角标签。
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Check, CircleDashed, EyeOff, Minus } from 'lucide-react';
import { proseParts, type Attitude, type ScriptVerdict } from '@/lib/mentorHall';
import type { ModeFit } from '@/lib/mentorJournal';
import { StockLink } from './StockLink';
import '../pages/mentorHall.css';

/** 已用时长写成「45 秒」「2 分 5 秒」 */
export function elapsedText(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分 ${s % 60} 秒`;
}

/** 从 since 起已经过了多久，每秒走一次。now 只给测试用，给了就不走表 */
export function ElapsedSince({since, now: fixedNow}: {since: number; now?: number}) {
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    if (fixedNow !== undefined) return;
    const timer = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [fixedNow]);
  return <span className="num">{elapsedText((fixedNow ?? tick) - since)}</span>;
}

export const SIMULATED ='按公开发帖和交割单蒸馏的人格档案生成，不是本人发言，不构成买卖建议。';

export type Tone = 'plain' | 'solid' | 'accent' | 'warn' | 'up' | 'down' | 'ghost';
/** 2px 圆角的小标签。tone 只换底色和字色，不描边 */
export function Tag({tone = 'plain', title, children}: {tone?: Tone; title?: string; children: ReactNode}) {
  return <span className="mh-tag" data-tone={tone} title={title}>{children}</span>;
}

export function SimulatedTag() {
  const id = useId();
  return <span className="info-tip relative inline-flex">
    <span className="mh-tag mh-tag-help" data-tone="ghost" tabIndex={0} aria-describedby={id}>模拟视角</span>
    <span id={id} role="tooltip" className="info-tip-card floating">{SIMULATED}</span>
  </span>;
}

const ATTITUDE: Record<Attitude, {tone: Tone; Icon: typeof Check; tip: string}> = {
  '可出手': {tone: 'solid', Icon: Check, tip: '有常用打法的条件齐了'},
  '等信号': {tone: 'warn', Icon: CircleDashed, tip: '有常用打法只差一步，等条件出现'},
  '不做': {tone: 'plain', Icon: Minus, tip: '所有常用打法都不适用'},
  '未看盘': {tone: 'ghost', Icon: EyeOff, tip: '这个交易日还没有他的手记'},
};
/** 态度标签：由程序从模式适配推出。文字 + 图形，不只靠颜色 */
export function AttitudeTag({attitude}: {attitude: Attitude}) {
  const {tone, Icon, tip} = ATTITUDE[attitude];
  return <span className="mh-tag" data-tone={tone} title={tip}><Icon size={11} strokeWidth={2} aria-hidden="true"/>{attitude}</span>;
}

const FIT: Record<ModeFit, {tone: Tone; Icon: typeof Check}> = {
  '条件齐': {tone: 'solid', Icon: Check}, '差一步': {tone: 'warn', Icon: CircleDashed}, '不适用': {tone: 'ghost', Icon: Minus},
};
export function FitTag({fit}: {fit: ModeFit}) {
  const {tone, Icon} = FIT[fit];
  return <span className="mh-tag" data-tone={tone}><Icon size={11} strokeWidth={2} aria-hidden="true"/>{fit}</span>;
}

const VERDICT: Record<ScriptVerdict, {tone: Tone; Icon: typeof Check | null}> = {
  '应验': {tone: 'solid', Icon: Check}, '落空': {tone: 'warn', Icon: Minus}, '还在走': {tone: 'accent', Icon: CircleDashed}, '待对账': {tone: 'ghost', Icon: null},
};
export function VerdictTag({verdict}: {verdict: ScriptVerdict}) {
  const {tone, Icon} = VERDICT[verdict];
  return <span className="mh-tag" data-tone={tone}>{Icon && <Icon size={11} strokeWidth={2} aria-hidden="true"/>}{verdict}</span>;
}

export interface ProseContext {
  /** 没核对上的数字 */
  flagged?: ReadonlySet<string>;
  /** 股票名 → 代码；对上代码的渲染成能点开个股抽屉的标签 */
  codes?: Record<string, string>;
  /** 要认出来的股票名（没对上代码的只加重，不能点） */
  stocks?: readonly string[];
  date?: string;
}
/** 一句话：数字换等宽并轻微加重；认得出的股票名变成可点的股票标签 */
export function Prose({text, ctx = {}}: {text: string; ctx?: ProseContext}) {
  return <>{proseParts(text, ctx.stocks).map((part, i) => {
    if (part.kind === 'num') {
      const off = ctx.flagged?.has(part.text.replace(/%$/, ''));
      return <span key={i} className="num mh-n" {...(off ? {'data-unverified': '', title: '这个数字没在当日数据里找到'} : {})}>{part.text}</span>;
    }
    if (part.kind === 'stock') {
      const code = ctx.codes?.[part.text];
      return code
        ? <StockLink key={i} code={code} name={part.text} meta={{name: part.text, ...(ctx.date ? {date: ctx.date} : {})}} className="mh-stock"/>
        : <span key={i} className="mh-stock-plain">{part.text}</span>;
    }
    return part.text;
  })}</>;
}

/** 面板：标题行 + 内容。tone 给整块一层极淡的底色 */
export function Block({title, count, tip, extra, tone, label, className, children}: {
  title?: ReactNode; count?: ReactNode; tip?: ReactNode; extra?: ReactNode; tone?: 'up' | 'down' | 'warn' | 'flat';
  label?: string; className?: string; children: ReactNode;
}) {
  return <section className={'mh-block' + (className ? ' ' + className : '')} data-tone={tone} aria-label={label ?? (typeof title === 'string' ? title : undefined)}>
    {title && <header className="mh-block-head"><h3>{title}</h3>{count != null && <span className="num mh-count">{count}</span>}{tip}{extra && <span className="mh-block-extra">{extra}</span>}</header>}
    {children}
  </section>;
}

/** 「标签 + 一句话」的一行：标签定宽，句子可换行 */
export function Labeled({label, tone = 'plain', children}: {label: string; tone?: Tone; children: ReactNode}) {
  return <div className="mh-kv"><span className="mh-tag" data-tone={tone}>{label}</span><p>{children}</p></div>;
}

/** 原帖出处：有网址的编号做成可点的小标签（新标签页打开），没有索引时只写条数 */
export function Refs({refs, links}: {refs: number[]; links?: Record<string, {date: string; url: string}> | null}) {
  if (!refs.length) return null;
  const linked = links ? refs.flatMap(n => links[String(n)] ? [{n, ...links[String(n)]!}] : []) : [];
  if (!linked.length) return <span className="mh-refs"><span className="mh-ref-count num">出处 {refs.length} 条</span></span>;
  return <span className="mh-refs" aria-label="原帖出处"><span className="mh-ref-label">出处</span>
    {linked.slice(0, 6).map(r => <a key={r.n} className="mh-ref num" href={r.url} target="_blank" rel="noreferrer" title={'打开原帖' + (r.date ? '（' + r.date + '）' : '')}>{r.date ? r.date.slice(0, 10) : '#' + r.n}</a>)}
    {refs.length > Math.min(6, linked.length) && <span className="mh-ref-count num">共 {refs.length} 条</span>}
  </span>;
}

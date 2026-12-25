// 游资页共用的小件：头像、签名走势、逐字说出来的话、态度、这票对不对路、看票之后的走势、AI 标识、等他看的过程。
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { InfoButton } from '@/components/ui/InfoButton';
import { signClass } from '@/components/ui/numFormat';
import { cn } from '@/lib/utils';
import { ATTITUDE_WHY, ATTITUDE_WORD, type Attitude } from '@/lib/mentorHall';
import { afterText, APPETITE_WHY, type Appetite, type MentorCard, type Signature, type TakeAfter } from '@/lib/mentorWorld';
import './mentor.css';

/** 每位人物一个识别色：放在哪个容器上，里面的强调色就跟他走 */
export const tone = (hue: number, extra: Record<string, string | number> = {}) => ({ '--h': hue, ...extra }) as CSSProperties;

/** 头像是他名字里的一个字，不画人像：这是模拟，不冒充真人 */
export function Avatar({ card, size = 40, className }: { card: Pick<MentorCard, 'glyph' | 'hue'>; size?: number; className?: string }) {
  return <span className={cn('mx-av', className)} style={tone(card.hue, { '--s': size + 'px' })} aria-hidden="true">{card.glyph}</span>;
}

// ── 签名走势：他最常出手的位置画成一条分时线，圆点是动手的地方 ──
type Key = [at: number, height: number];
const LIMIT = .96;
const SHAPES: Record<Signature, { keys: Key[]; act: number[]; label: string; limit?: true }> = {
  halfway: { keys: [[0, .16], [.12, .27], [.24, .2], [.4, .4], [.5, .52], [.62, .74], [.7, LIMIT], [1, LIMIT]], act: [.47], label: '半路跟进，等别人封板', limit: true },
  board: { keys: [[0, .28], [.14, .44], [.28, .38], [.44, .7], [.55, LIMIT], [1, LIMIT]], act: [.55], label: '封板那一下动手', limit: true },
  relay: { keys: [[0, .08], [.1, .34], [.3, .34], [.34, .28], [.44, .6], [.62, .6], [.66, .54], [.76, .86], [1, .86]], act: [.44, .76], label: '二板、三板接力往上加' },
  dip: { keys: [[0, .74], [.14, .6], [.28, .38], [.42, .14], [.5, .1], [.68, .4], [.84, .62], [1, .8]], act: [.47], label: '跌透了、没人要的时候接' },
  reseal: { keys: [[0, .36], [.18, .6], [.3, LIMIT], [.44, LIMIT], [.52, .72], [.6, .64], [.69, LIMIT], [1, LIMIT]], act: [.68], label: '砸开又封回去的那一下', limit: true },
  trend: { keys: [[0, .08], [.2, .42], [.33, .27], [.54, .66], [.67, .5], [.88, .92], [1, .86]], act: [.33, .67], label: '沿着趋势在回踩处上车' },
  auction: { keys: [[0, .12], [.07, .12], [.08, .54], [.2, .7], [.3, .6], [.46, LIMIT], [1, LIMIT]], act: [.08], label: '竞价就把仓位定下来', limit: true },
};
export const signatureLabel = (s: Signature) => SHAPES[s].label;
const W = 240, H = 84, PAD = 6;
const heightAt = (keys: Key[], t: number) => {
  const i = Math.max(1, keys.findIndex(k => k[0] >= t)), [a, b] = [keys[i - 1]!, keys[i]!];
  return a[1] + (b[1] - a[1]) * Math.min(1, Math.max(0, (t - a[0]) / Math.max(.0001, b[0] - a[0])));
};
/** 关键点之间补上细碎的抖动，看起来是盘口走出来的；封死的那段是平的 */
export function signaturePath(kind: Signature) {
  const { keys, act } = SHAPES[kind], y = (h: number) => PAD + (1 - h) * (H - PAD * 2), N = 96;
  const point = (t: number) => {
    const h = heightAt(keys, t), shake = h >= LIMIT - .01 ? 0 : (Math.sin(t * 91) + Math.sin(t * 47 + 1.3) * .8 + Math.sin(t * 171) * .5) * .016;
    return [t * W, y(Math.min(LIMIT, h + shake))] as const;
  };
  return {
    line: Array.from({ length: N + 1 }, (_, i) => point(i / N)).map(([px, py], i) => `${i ? 'L' : 'M'}${px.toFixed(1)} ${py.toFixed(1)}`).join(''),
    acts: act.map(t => ({ at: t, x: t * W, y: y(heightAt(keys, t)) })), limitY: y(LIMIT),
  };
}
export function SignatureLine({ kind, className, replay }: { kind: Signature; className?: string; replay?: string | number }) {
  const { line, acts, limitY } = useMemo(() => signaturePath(kind), [kind]);
  return <svg key={replay} className={cn('mx-sig', className)} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={'常出手的位置：' + SHAPES[kind].label}>
    {SHAPES[kind].limit && <line className="mx-sig-limit" x1="0" x2={W} y1={limitY} y2={limitY}/>}
    <path className="mx-sig-area" d={`${line}L${W} ${H}L0 ${H}Z`}/>
    <path className="mx-sig-line" d={line} pathLength={1}/>
    {acts.map(a => <g key={a.at} className="mx-sig-act" style={{ '--at': a.at } as CSSProperties}><circle cx={a.x} cy={a.y} r="9"/><circle cx={a.x} cy={a.y} r="3.4"/></g>)}
  </svg>;
}

const still = () => typeof window === 'undefined' || !window.matchMedia || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
/** 像当面说出来一样逐字出现。整句一开始就在页面里占好位置，读屏直接念整句 */
export function Spoken({ text, pace = 34, className }: { text: string; pace?: number; className?: string }) {
  const chars = useMemo(() => [...text], [text]);
  const [shown, setShown] = useState(chars.length);
  useEffect(() => {
    if (still()) { setShown(chars.length); return; }
    setShown(0);
    let n = 0, timer = 0;
    const step = () => { n++; setShown(n); if (n < chars.length) timer = window.setTimeout(step, /[，。！？、；,.!?]/.test(chars[n - 1]!) ? pace * 5 : pace); };
    timer = window.setTimeout(step, 120);
    return () => window.clearTimeout(timer);
  }, [chars, pace]);
  const done = shown >= chars.length;
  return <span className={cn('mx-spoken', className)} data-done={done || undefined}>
    <span className="sr-only">{text}</span>
    <span aria-hidden="true">{chars.slice(0, shown).join('')}{!done && <i className="mx-caret"/>}<span className="mx-unsaid">{chars.slice(shown).join('')}</span></span>
  </span>;
}

export function AiBadge({ children }: { children?: ReactNode }) {
  return <span className="mx-ai">AI 模拟 · 非本人<InfoButton label="这是怎么来的" align="end">
    {children ?? <>按他公开发过的帖子、访谈和交割单整理出人格档案，再由 AI 按档案和当天公开行情模拟他会怎么说。不是本人发言，和本人没有关系，不构成投资建议。</>}
  </InfoButton></span>;
}

export function AttitudeMark({ value }: { value: Attitude }) {
  return <span className="mx-mark" data-v={value} title={ATTITUDE_WHY[value]}>{ATTITUDE_WORD[value]}</span>;
}
/** 这只票是不是他做的那一类。只说票；他这会儿出不出手看旁边的态度 */
export function AppetiteMark({ value, big }: { value: Appetite; big?: boolean }) {
  return <span className={cn('mx-mark', big && 'mx-mark-big')} data-v={value} title={APPETITE_WHY[value]}>{value}</span>;
}
/** 看票之后这只票怎么走的：行情事实，程序按日 K 算，摆在看法旁边让人自己对照，不评对错 */
export function AfterNote({ after, label = '之后', className }: { after: TakeAfter; label?: string; className?: string }) {
  return <p className={cn('mx-after', className)}><b>{label}</b><span className={'num ' + signClass(after.close)}>{afterText(after)}</span></p>;
}
/** 他写这份看票时对大盘的态度：同一天对哪只票都一样，所以单独摆，不混进「对不对路」里 */
export function StanceNote({ name, stance }: { name: string; stance: { date: string; slot: string; attitude: Attitude; line: string } }) {
  return <p className="mx-stance"><span>{name}这会儿对大盘</span><AttitudeMark value={stance.attitude}/><q>{stance.line}</q><small>{when(stance)}的看盘</small></p>;
}

/** 稿子底下的小字：没对上的数字照说；没取到的资料收起来，点开才列（多是取数的技术说明，原样摆出来读的人看不懂） */
export function Footnotes({ unverified, gaps }: { unverified: string[]; gaps: string[] }) {
  if (!unverified.length && !gaps.length) return null;
  return <div className="mx-notes mx-dim mx-small">
    {unverified.length > 0 && <p>画虚线的数字没在当天资料里对上：{unverified.join('、')}。</p>}
    {gaps.length > 0 && <details><summary>有 {gaps.length} 项资料这次没取到，他是在没有它们的情况下说的</summary><ul>{gaps.map(g => <li key={g}>{g}</li>)}</ul></details>}
  </div>;
}

export function useSeconds(running: boolean): number {
  const [n, setN] = useState(0), since = useRef(0);
  useEffect(() => {
    if (!running) return;
    since.current = Date.now(); setN(0);
    const timer = window.setInterval(() => setN(Math.floor((Date.now() - since.current) / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  return n;
}
/** 等他看完：把他看票的顺序一步步亮起来。步子是他的，快慢是估的，所以同时写明已经等了多久 */
export function Looking({ name, steps, verb = '正在看' }: { name: string; steps: string[]; verb?: string }) {
  const seconds = useSeconds(true), at = Math.min(steps.length - 1, Math.floor(seconds / 8));
  return <div className="mx-looking" role="status">
    <p><strong>{name}</strong>{verb}<span className="num">{seconds} 秒</span></p>
    <ol>{steps.map((s, i) => <li key={s} data-on={i < at ? 'done' : i === at ? 'now' : undefined}>{s}</li>)}</ol>
    <p className="mx-dim">一般要一两分钟。可以先去别处看，写好会留在这里。</p>
  </div>;
}

export function Section({ title, note, extra, children, className }: { title: ReactNode; note?: ReactNode; extra?: ReactNode; children: ReactNode; className?: string }) {
  return <section className={cn('mx-sec', className)}>
    <header><h2>{title}</h2>{note && <span className="mx-dim">{note}</span>}{extra && <span className="mx-sec-extra">{extra}</span>}</header>
    {children}
  </section>;
}
export const problem = (e: unknown, fallback = '这次没成，再试一次。') => e instanceof Error && e.message ? e.message : fallback;
export const when = (e: { date: string; slot: string }) => `${e.date.slice(5)} ${e.slot}`;

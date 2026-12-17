// 游资页的数据和不依赖界面的小计算：大厅、房间、看票、聊天。
import { useEffect, useState } from 'react';
import { backend, callBackend, selectedAiRuntime } from './backend';
import { liveMatches, parseSearch, searchKey, type SearchResult, type SymbolMatch } from './symbolSearch';
import type { Attitude, Persona, PersonaSources } from './mentorHall';
import type { JournalEntry, ModeFit } from './mentorJournal';

export type Signature = 'halfway' | 'board' | 'relay' | 'dip' | 'reseal' | 'trend' | 'auction';
export type Appetite = '对胃口' | '再看看' | '不碰';
export interface MentorCard {
  tier: 'hot' | 'classic'; glyph: string; hue: number; signature: Signature; tagline: string; tags: string[]; status: string;
  claims: { text: string; by: '自述' | '第三方' }[]; seats: string[];
}
export interface MentorToday {
  date: string; slot: string; generatedAt: string; attitude: Attitude; lean: number; stageId: string; stageName: string; line: string;
  watch: { stock: string; code?: string }[];
}
export interface HallMentor {
  id: string; name: string; card: MentorCard; basis: { quotes: number; from: string; to: string };
  steps: string[]; modes: number; cases: number; today: MentorToday | null; said: string[]; recent: { date: string; view: string } | null;
}
export interface BriefTake { id: string; mentorId: string; date: string; slot: string; generatedAt: string; appetite: Appetite; line: string }
export interface TableStock { symbol: string; name: string; date: string; close: number | null; change: number | null; trend: number[]; takes: BriefTake[] }
export interface Hall { date: string | null; mentors: HallMentor[]; table: TableStock[] }

export interface WorldPersona extends Omit<Persona, 'voice'> {
  card: MentorCard;
  look: { order: { step: string; ask: string; pass: string; kill: string }[]; loves: string[]; hates: string[] };
  now: { date: string; view: string; refs: number[] }[];
  voice: { traits: string[]; lines: { text: string; refs: number[] }[] };
}
export interface Room {
  persona: WorldPersona; refCount: number; sources: PersonaSources; today: MentorToday | null;
  dates: string[]; entry: JournalEntry | null; versions: number;
  /** 有没有整理成表的公开交割单 */
  deeds: boolean;
}
export interface TakeBar { date: string; open: number; high: number; low: number; close: number; volume?: number | null }
export interface StockTakeEntry {
  id: string; mentorId: string; symbol: string; name: string; date: string; slot: string; generatedAt: string; appetite: Appetite;
  take: {
    line: string; eyes: { step: string; see: string; say: string; ok: '过关' | '存疑' | '不过' }[]; marks: { date: string; note: string }[];
    modes: { modeId: string; fit: ModeFit; why: string }[]; want: string; drop: string;
    like?: { date: string; stock: string; why: string }; talk: string;
  };
  unverified: string[]; gaps: string[]; bars: TakeBar[]; ownSeats?: { date: string; seat: string; net: number | null }[]; question?: string;
}
export interface ChatLine { id: string; from: 'me' | 'mentor'; text: string; at: string; stock?: { symbol: string; name: string }; unverified?: string[] }

const person = (id: string) => '/mentors/' + encodeURIComponent(id);
const post = (body: object, signal?: AbortSignal): RequestInit => ({ method: 'POST', signal, body: JSON.stringify({ ...body, ...selectedAiRuntime() }) });
export const worldApi = {
  hall: (signal?: AbortSignal) => callBackend<Hall>('/view/mentor_hall', { signal }),
  room: (id: string, date: string, signal?: AbortSignal) =>
    callBackend<Room>('/view/mentor_room?' + new URLSearchParams({ mentor: id, ...(date && { date }) }), { signal }),
  stock: (symbol: string, signal?: AbortSignal) => callBackend<{ symbol: string; takes: StockTakeEntry[] }>('/view/mentor_stock?symbol=' + symbol, { signal }),
  look: (id: string, symbol: string, opts: { question?: string; again?: boolean } = {}, signal?: AbortSignal) =>
    callBackend<StockTakeEntry>(person(id) + '/stocks', post({ symbol, ...opts }, signal)),
  looked: (id: string, signal?: AbortSignal) => callBackend<{ takes: BriefLooked[] }>(person(id) + '/stocks', { signal }),
  takes: (id: string, symbol: string, signal?: AbortSignal) => callBackend<{ takes: StockTakeEntry[] }>(person(id) + '/stocks/' + symbol, { signal }),
  talk: (id: string, signal?: AbortSignal) => callBackend<{ lines: ChatLine[] }>(person(id) + '/talk', { signal }),
  say: (id: string, message: string, symbol?: string, signal?: AbortSignal) => callBackend<{ lines: ChatLine[] }>(person(id) + '/talk', post({ message, ...(symbol && { symbol }) }, signal)),
  forget: (id: string) => callBackend<{ lines: ChatLine[] }>(person(id) + '/talk', { method: 'DELETE' }),
  write: (id: string, date: string, again: boolean, signal?: AbortSignal) =>
    callBackend<{ entry: JournalEntry; versions: number }>(person(id) + '/journal', post({ ...(date && { date }), ...(again && { again }) }, signal)),
};
export interface BriefLooked { id: string; symbol: string; name: string; date: string; slot: string; generatedAt: string; appetite: Appetite; line: string }

// ── 页面里的位置 ──
export const ROOM_TABS = [
  { key: 'today', label: '看盘', hint: '他按自己的打法看今天的盘' },
  { key: 'stock', label: '看票', hint: '给他一只票，看他怎么看' },
  { key: 'talk', label: '聊两句', hint: '想问什么直接问' },
  { key: 'playbook', label: '他的打法', hint: '看票顺序、常用打法、原则、怎么变过来的' },
  { key: 'deeds', label: '实战记录', hint: '公开交割单和持仓截图整理出的逐笔成交' },
  { key: 'ledger', label: '说过的对不对', hint: '他写的三种剧本和第二天实际发生的事并排' },
  { key: 'drill', label: '跟他练', hint: '先写自己的判断，再看他怎么想' },
  { key: 'sources', label: '原帖', hint: '公开原帖、问答和素材' },
] as const;
export type RoomTab = typeof ROOM_TABS[number]['key'];
export const roomTab = (v: string | null): RoomTab => ROOM_TABS.find(t => t.key === v)?.key ?? 'today';
export const roomHref = (mentor: string, tab: RoomTab = 'today', extra: Record<string, string> = {}) =>
  '/distillation?' + new URLSearchParams({ mentor, ...(tab !== 'today' && { tab }), ...extra });
export const tableHref = (symbol: string) => '/distillation?stock=' + symbol;

/** 大厅那句大字轮到谁：今天开过口的在前，当红在前；都没开口时用他公开语录的话 */
export interface Utterance { mentor: HallMentor; text: string; kind: 'sim' | 'said'; note: string }
export function utterances(mentors: HallMentor[]): Utterance[] {
  const hot = (m: HallMentor) => Number(m.card.tier === 'hot');
  const spoke = mentors.filter(m => m.today).sort((a, b) => b.today!.date.localeCompare(a.today!.date) || hot(b) - hot(a));
  if (spoke.length) return spoke.map(m => ({ mentor: m, text: m.today!.line, kind: 'sim', note: `${m.today!.date.slice(5)} ${m.today!.slot}` }));
  return [...mentors].sort((a, b) => hot(b) - hot(a)).flatMap(m => m.said[0] ? [{ mentor: m, text: m.said[0], kind: 'said' as const, note: '公开语录' }] : []);
}

/** 头像在「偏守—偏攻」轴上怎么摆：同一处挤在一起的往上叠，返回横向百分比和第几层 */
export function seatsOnAxis(items: { id: string; lean: number }[], gap = 5.2): Map<string, { x: number; row: number }> {
  const out = new Map<string, { x: number; row: number }>(), rows: number[][] = [];
  for (const it of [...items].sort((a, b) => a.lean - b.lean || a.id.localeCompare(b.id))) {
    const x = 4 + it.lean * 92;
    let row = rows.findIndex(r => r.every(o => Math.abs(o - x) >= gap));
    if (row < 0) { row = rows.length; rows.push([]); }
    rows[row]!.push(x);
    out.set(it.id, { x, row });
  }
  return out;
}

export const APPETITES: Appetite[] = ['对胃口', '再看看', '不碰'];
/** 几位对同一只票的态度放在一起说一句，只数数，不下结论 */
export function tableSummary(takes: { appetite: Appetite }[]): string {
  const n = (a: Appetite) => takes.filter(t => t.appetite === a).length;
  const parts = APPETITES.flatMap(a => n(a) ? [`${n(a)} 位${a}`] : []);
  return parts.length ? parts.join('，') : '还没人看过';
}

// ── 找股票 ──
export function useStockPicker(text: string): { matches: SymbolMatch[]; loading: boolean; error: string } {
  const [found, setFound] = useState<SearchResult | null>(null);
  const [state, setState] = useState({ loading: false, error: '' });
  useEffect(() => {
    const query = searchKey(text);
    if (!query || query.length > 30) { setState({ loading: false, error: '' }); return; }
    const ctl = new AbortController();
    setState({ loading: true, error: '' });
    const timer = window.setTimeout(() => {
      backend.runTool<unknown>('search', { query }, ctl.signal).then(out => {
        if (ctl.signal.aborted) return;
        const r = parseSearch(out);
        if (r.ok) setFound({ query, matches: r.matches });
        setState({ loading: false, error: r.ok ? '' : r.error });
      }).catch((e: unknown) => { if (!ctl.signal.aborted) setState({ loading: false, error: e instanceof Error ? e.message : '没搜成，再试一次' }); });
    }, 140);
    return () => { ctl.abort(); window.clearTimeout(timer); };
  }, [text]);
  return { matches: liveMatches(found, text).filter(m => m.market === 'CN' && /^\d{6}$/.test(m.symbol)).slice(0, 6), ...state };
}

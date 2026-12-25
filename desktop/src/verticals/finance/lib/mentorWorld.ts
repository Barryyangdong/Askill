// 游资页的数据和不依赖界面的小计算：大厅、房间、看票、聊天。
import { callBackend, selectedAiRuntime } from './backend';
import { useSymbolSuggest } from './useSymbolSuggest';
import type { SymbolMatch } from './symbolSearch';
import type { Attitude, Persona, PersonaSources } from './mentorHall';
import { shortModeTitle, type JournalEntry, type ModeFit } from './mentorJournal';

export type Signature = 'halfway' | 'board' | 'relay' | 'dip' | 'reseal' | 'trend' | 'auction';
/** 这只票是不是他做的那一类。只说票，不说他这会儿出不出手（那是态度，取自他当天的看盘） */
export type Appetite = '对路' | '再看看' | '不对路';
export const APPETITE_WHY: Record<Appetite, string> = { 对路: '这只票是他做的那一类', 再看看: '沾边，但有地方他还没认', 不对路: '不是他做的那一类' };
export interface MentorCard {
  tier: 'hot' | 'classic'; glyph: string; hue: number; signature: Signature; tagline: string; tags: string[]; status: string;
  claims: { text: string; by: '自述' | '第三方' }[]; seats: string[];
}
export interface MentorToday {
  date: string; slot: string; generatedAt: string; attitude: Attitude; lean: number; stageId: string; stageName: string; line: string;
  watch: { stock: string; code?: string }[];
  /** 下面几项取自看盘全文：条件齐的出手打法、在等信号的那张还差的一样、今天用得上的防守打法、都不做时最接近的那张 */
  ready?: string[]; waiting?: { mode: string; lack: string } | null; using?: string[]; closest?: { mode: string; lacks: number } | null;
}
export interface HallMentor {
  id: string; name: string; card: MentorCard; basis: { quotes: number; from: string; to: string };
  steps: string[]; modes: number; cases: number; today: MentorToday | null; said: string[]; recent: { date: string; view: string } | null;
}
export interface BriefTake { id: string; mentorId: string; symbol: string; name: string; date: string; slot: string; generatedAt: string; appetite: Appetite; line: string;
  /** 这只票在他眼里的身份 */
  role?: string;
  /** 他写这份看票时对大盘的态度 */
  stance?: Attitude }
/** 看票之后这只票怎么走的，都相对看票那天的收盘：下一个交易日的开盘、收盘，到最新一天的累计。程序按日 K 算 */
export interface TakeAfter { nextDate: string; open: number; close: number; limit: 'up' | 'down' | null; days: number; lastDate: string; total: number }
export interface TableStock { symbol: string; name: string; date: string; close: number | null; change: number | null; trend: number[]; takes: BriefTake[]; after?: TakeAfter | null }
/** 最新这一天看过盘的人里各种态度有几位，和各自上一篇比谁变了 */
export interface HallMood { date: string; seen: number; counts: Record<Exclude<Attitude, '未看盘'>, number>; moved: { id: string; name: string; from: Attitude; to: Attitude; dir: '攻' | '守' }[]; prevDate: string | null }
export interface Hall { date: string | null; mentors: HallMentor[]; mood?: HallMood | null; table: TableStock[] }

export interface WorldPersona extends Omit<Persona, 'voice'> {
  card: MentorCard;
  look: { order: { step: string; scope?: LookScope; ask: string; pass: string; kill: string }[]; loves: string[]; hates: string[] };
  now: { date: string; view: string; refs: number[] }[];
  voice: { traits: string[]; lines: { text: string; refs: number[] }[] };
}
export interface Room {
  persona: WorldPersona; refCount: number; sources: PersonaSources; today: MentorToday | null;
  dates: string[]; entry: JournalEntry | null; versions: number;
  /** 有没有整理成表的公开交割单 */
  deeds: boolean;
  /** 他最近看过的票（不带提问写的那份），新的在前 */
  looked?: BriefTake[];
}
/** 看票顺序里的一步看的是什么：market = 大盘和情绪（在看盘里判）；stock = 这只票自己（看票时逐步判）；self = 自己的仓位和计划（模拟视角不判） */
export type LookScope = 'market' | 'stock' | 'self';
export const stockSteps = (order: { step: string; scope?: LookScope }[]) => order.filter(o => (o.scope ?? 'stock') === 'stock');
export interface TakeBar { date: string; open: number; high: number; low: number; close: number; volume?: number | null }
export interface StockTakeEntry {
  id: string; mentorId: string; symbol: string; name: string; date: string; slot: string; generatedAt: string; appetite: Appetite;
  take: {
    line: string; role?: string; eyes: { step: string; see: string; say: string; ok: '过关' | '存疑' | '不过' }[]; marks: { date: string; note: string }[];
    modes: { modeId: string; fit: ModeFit; why: string }[]; want: string; drop: string;
    like?: { date: string; stock: string; why: string }; talk: string;
  };
  unverified: string[]; gaps: string[]; bars: TakeBar[]; ownSeats?: { date: string; seat: string; net: number | null }[]; question?: string;
  /** 他写这份看票时对大盘的态度和那句话，取自他最近一篇看盘 */
  stance?: { date: string; slot: string; attitude: Attitude; line: string };
  after?: TakeAfter;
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
export interface BriefLooked { id: string; symbol: string; name: string; date: string; slot: string; generatedAt: string; appetite: Appetite; line: string; role?: string }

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

/** 从守到攻的四档，大厅那条轴从左到右就按这个顺序 */
export const AXIS_ORDER: Exclude<Attitude, '未看盘'>[] = ['在防守', '不做', '等信号', '可出手'];
/**
 * 大厅那条「偏守—偏攻」轴：按态度分成几档排成一排，同一档里离出手越近越靠右，没有人的档不摆。
 * 原来按一个分数把头像摆在轴上、挤在一处的往上叠：二十三位里十几位分数差不多，收盘后叠出十层，第一屏只剩一摞头像。
 */
export function axisGroups<T extends { id: string; today?: { attitude: Attitude; lean: number } | null }>(people: T[]): { attitude: Exclude<Attitude, '未看盘'>; people: T[] }[] {
  return AXIS_ORDER.map(attitude => ({ attitude, people: people.filter(p => p.today?.attitude === attitude).sort((a, b) => a.today!.lean - b.today!.lean || a.id.localeCompare(b.id)) })).filter(g => g.people.length);
}

export const APPETITES: Appetite[] = ['对路', '再看看', '不对路'];
/** 几位对同一只票的态度放在一起说一句，只数数，不下结论 */
export function tableSummary(takes: { appetite: Appetite }[]): string {
  const n = (a: Appetite) => takes.filter(t => t.appetite === a).length;
  const parts = APPETITES.flatMap(a => n(a) ? [`${n(a)} 位${a}`] : []);
  return parts.length ? parts.join('，') : '还没人看过';
}

const signed = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(2)}%`;
/** 看票之后怎么走的，说成一句：只有一天就说那一天，过了几天再带上累计 */
export function afterText(a: TakeAfter): string {
  const day = `${a.nextDate.slice(5)} ${a.limit === 'up' ? '涨停' : a.limit === 'down' ? '跌停' : '收'} ${signed(a.close)}`;
  return a.days > 1 ? `${day}，到 ${a.lastDate.slice(5)} 累计 ${signed(a.total)}` : day;
}
/** 和各自上一篇比谁变了：转攻的一句、收手的一句，名字太多就只列前几位 */
export function movedText(mood: HallMood, max = 4): string[] {
  const line = (dir: '攻' | '守', verb: string) => { const who = mood.moved.filter(m => m.dir === dir); return who.length ? [`${who.slice(0, max).map(m => m.name).join('、')}${who.length > max ? ` 等 ${who.length} 位` : ''}${verb}`] : []; };
  return [...line('攻', '比上一篇更敢出手'), ...line('守', '比上一篇收了手')];
}
/** 短句单独摆出来时去掉句尾的标点（看盘里「差什么」是一条条短句，有的自带逗号、句号） */
export const bare = (s: string) => s.replace(/[。；;，,、\s]+$/, '');
/** 态度后面跟的半句：对上了哪张打法、还差哪一样、在用哪张防守的；一样都没有就不显示 */
export function fitText(t: MentorToday): { label: string; text: string } | null {
  if (t.ready?.length) return { label: '对上', text: t.ready.map(shortModeTitle).join('、') };
  if (t.attitude === '等信号' && t.waiting) return { label: '在等', text: bare(t.waiting.lack) };
  if (t.attitude === '不做' && t.closest) return { label: '最近的', text: `${shortModeTitle(t.closest.mode)}还差 ${t.closest.lacks} 样` };
  if (t.using?.length) return { label: '在用', text: t.using.map(shortModeTitle).join('、') };
  return null;
}
/** 「他看过的」一张单子：你带着问题请他看的和没带问题写的那份并在一起，一只票只留最新的一份，新的在前；你请的标出来 */
export function lookedList(mine: BriefLooked[], shared: BriefTake[]): (BriefLooked & { own: boolean })[] {
  const by = new Map<string, BriefLooked & { own: boolean }>();
  for (const t of [...mine.map(t => ({ ...t, own: true })), ...shared.map(t => ({ ...t, own: false }))]) {
    const had = by.get(t.symbol);
    if (!had || t.generatedAt > had.generatedAt) by.set(t.symbol, t);
  }
  return [...by.values()].sort((a, b) => b.generatedAt.localeCompare(a.generatedAt));
}
/** 今天把这只票列进「盯着的票」的人 */
export const namedBy = (mentors: HallMentor[], symbol: string, date?: string | null) => mentors.filter(m => (!date || m.today?.date === date) && m.today?.watch.some(w => w.code === symbol));

// ── 找股票 ──
export function useStockPicker(text: string): { matches: SymbolMatch[]; loading: boolean; error: string } {
  // 和全站同一套：A 股在本机名单里当场匹配（lib/useSymbolSuggest.ts）
  const { matches, pending, error } = useSymbolSuggest(text, { markets: ['CN'] });
  const shown = matches.filter(m => m.market === 'CN' && /^\d{6}$/.test(m.symbol)).slice(0, 6);
  return { matches: shown, loading: pending && !shown.length, error: shown.length ? '' : error };
}

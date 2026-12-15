// 游资板块的骨架：五个栏目、旧链接落到哪、默认看谁，以及圆桌、完整档案、对账三份只读数据。
import { callBackend } from './backend';
import { storageGet, storageSet } from './storage';
import type { JournalEntry, JournalReading, ModeFit } from './mentorJournal';

// ── 栏目 ──
export const HALL_TABS = [
  {key: 'today', label: '今天怎么看', hint: '他按自己的打法，对所选交易日盘面的判断'},
  {key: 'playbook', label: '他的打法', hint: '周期观、常用打法、原则与禁区、打法怎么变过来的'},
  {key: 'deeds', label: '实际怎么做', hint: '交割单和持仓截图整理出的逐笔成交、收盘持仓，和他当天的发言并排'},
  {key: 'ledger', label: '说过的对不对', hint: '他每天写的三种剧本，和下一个交易日实际发生的事并排'},
  {key: 'drill', label: '跟他练', hint: '先写下自己的判断，再揭开他的看法对照'},
  {key: 'sources', label: '原帖', hint: '公开原帖、截图和素材导入'},
] as const;
export type HallTab = typeof HALL_TABS[number]['key'];
const isTab = (v: string | null): v is HallTab => HALL_TABS.some(t => t.key === v);

/** 「原帖」里的三段 */
export type SourceSeg = 'quotes' | 'dialogues' | 'materials';

/**
 * 地址 → 栏目。新地址用 ?tab=；旧地址的 ?view=（desk / journal / insight / archive / study / materials）
 * 和中文的 ?tab=（方法研习、历史盲练…）落到新结构里对应的位置。
 */
export function hallLocation(params: URLSearchParams): {tab: HallTab; seg?: SourceSeg} {
  const tab = params.get('tab'), view = params.get('view');
  if (isTab(tab)) return {tab, ...(tab === 'sources' && isSeg(params.get('seg')) ? {seg: params.get('seg') as SourceSeg} : {})};
  if (view === 'materials') return {tab: 'sources', seg: 'materials'};
  if (view === 'archive' || view === 'study') {
    if (tab === '人物原话') return {tab: 'sources', seg: 'quotes'};
    if (tab === '原帖对话') return {tab: 'sources', seg: 'dialogues'};
    if (tab === '历史盲练' || tab === '今日盘面' || tab === '学习档案') return {tab: 'drill'};
    return {tab: 'playbook'};
  }
  return {tab: 'today'};
}
const isSeg = (v: string | null): v is SourceSeg => v === 'quotes' || v === 'dialogues' || v === 'materials';

/** 站内指向游资的链接统一从这里拼 */
export function hallHref(input: {mentor?: string; tab?: HallTab; date?: string; seg?: SourceSeg} = {}): string {
  const q = new URLSearchParams();
  if (input.mentor) q.set('mentor', input.mentor);
  if (input.tab && input.tab !== 'today') q.set('tab', input.tab);
  if (input.seg) q.set('seg', input.seg);
  if (input.date) q.set('date', input.date);
  const s = q.toString();
  return '/distillation' + (s ? '?' + s : '');
}

// ── 圆桌 ──
export type Attitude = '可出手' | '等信号' | '不做' | '未看盘';
export interface BoardSeat {
  id: string; name: string; attitude: Attitude; lastDate: string | null;
  date?: string; slot?: string; generatedAt?: string;
  stageId?: string; stageName?: string; core?: string; watch?: string[]; ready?: number; near?: number;
}
export interface Board { date: string; mentors: BoardSeat[] }

/** 态度由程序从模式适配推出，和服务端同一条规则 */
export function attitudeOf(reading: Pick<JournalReading, 'modes'> | undefined): Attitude {
  if (!reading) return '未看盘';
  if (reading.modes.some(m => m.fit === '条件齐')) return '可出手';
  if (reading.modes.some(m => m.fit === '差一步')) return '等信号';
  return '不做';
}
export const fitCounts = (modes: {fit: ModeFit}[]) => ({
  ready: modes.filter(m => m.fit === '条件齐').length, near: modes.filter(m => m.fit === '差一步').length,
});

const LAST_KEY = 'askill-mentor-last';
export const rememberMentor = (id: string) => storageSet(LAST_KEY, id);
export const lastMentor = () => storageGet(LAST_KEY) ?? '';

/**
 * 进游资板块先看谁：上次选的（有档案才算）→ 圆桌上当天已有手记的第一位 → 退学炒股 → 第一位有档案的 → 名单第一位。
 */
export function defaultMentorId(mentors: {id: string; persona?: boolean}[], board: Board | undefined, last: string): string | undefined {
  const has = (id: string | undefined) => !!id && mentors.some(m => m.id === id && m.persona);
  if (has(last)) return last;
  const written = board?.mentors.find(s => s.attitude !== '未看盘' && has(s.id));
  if (written) return written.id;
  if (has('tuixue')) return 'tuixue';
  return (mentors.find(m => m.persona) ?? mentors[0])?.id;
}

// ── 完整档案 ──
export interface PersonaStage { id: string; name: string; signs: string[]; stance: string; position: string; refs: number[] }
export interface PersonaCase { date: string; stock: string; what: string; outcome: string; refs: number[] }
export interface PersonaMode {
  id: string; title: string; stages: string[]; setup: string; pick: string; entry: string; exit: string; size: string; invalid: string;
  mistakes: string[]; cases: PersonaCase[]; refs: number[];
}
export interface PersonaLine { text: string; refs: number[] }
export interface Persona {
  id: string; name: string; edition: string;
  basis: {quotes: number; from: string; to: string; holdoutFrom?: string};
  portrait: string;
  cycle: {note: string; stages: PersonaStage[]};
  modes: PersonaMode[];
  principles: PersonaLine[]; taboos: PersonaLine[];
  evolution: {period: string; change: string; refs: number[]}[];
  behavior?: {topic: string; observed: string; sample: string; conflict?: string}[];
  voice?: {traits: string[]};
  gaps: string[];
}
export type PersonaSources = {total: number; links: Record<string, {date: string; url: string}>} | null;
export type PersonaView = {available: false} | {available: true; persona: Persona; refCount: number; sources: PersonaSources};

// ── 对账 ──
export type ScriptVerdict = '应验' | '落空' | '还在走' | '待对账';
export type ScriptKey = 'better' | 'asExpected' | 'worse';
export interface LedgerCell { key: string; label: string; unit: string; value: number | null; prev: number | null; why?: string }
export interface LedgerNext {
  eligible?:boolean; exclusion?:string; entryId?:string;
  date: string; settled: boolean | null; readings: LedgerCell[];
  journal: {stageName: string; core: string; review?: string} | null;
  verdicts: Record<ScriptKey, ScriptVerdict>;
}
export interface LedgerDay {
  entryId?:string;generatedAt?:string;edition?:string;version?:number;
  date: string; slot: string; versions: number; attitude: Attitude; stageId: string; stageName: string; core: string;
  plan: JournalReading['plan']; watch: {stock: string; code?:string; need: string; drop: string}[];
  next: LedgerNext | null; nextWhy?: string;
}
export type Ledger = {available: false} | {available: true; persona: {name: string; stages: {id: string; name: string}[]}; days: LedgerDay[]; marketGap?: string};

export const SCRIPTS: {key: ScriptKey; label: string; tone: 'up' | 'flat' | 'down'}[] = [
  {key: 'better', label: '比预期强', tone: 'up'}, {key: 'asExpected', label: '和预期一样', tone: 'flat'}, {key: 'worse', label: '比预期弱', tone: 'down'},
];

/** 对账战绩：只数判得出来的 */
export function ledgerTally(days: LedgerDay[]) {
  const tally = {hit: 0, miss: 0, open: 0, pending: 0};
  for (const day of days) {
    const verdicts = day.next?.settled===true&&day.next.eligible!==false ? Object.values(day.next.verdicts) : [];
    if (verdicts.includes('应验')) tally.hit++;
    else if (verdicts.includes('落空')) tally.miss++;
    else if (verdicts.includes('还在走')) tally.open++;
    else tally.pending++;
  }
  return tally;
}

const person = (id: string) => '/mentors/' + encodeURIComponent(id);
export const hallApi = {
  board: (date: string, signal?: AbortSignal) => callBackend<Board>('/mentors/board' + (date ? '/' + encodeURIComponent(date) : ''), {signal}),
  original: (id:string,date:string,entry:string,signal?:AbortSignal) => callBackend<JournalEntry>(person(id)+'/journal/'+encodeURIComponent(date)+'/'+encodeURIComponent(entry),{signal}),
  persona: (id: string, signal?: AbortSignal) => callBackend<PersonaView>(person(id) + '/persona', {signal}),
  ledger: (id: string, signal?: AbortSignal) => callBackend<Ledger>(person(id) + '/ledger', {signal}),
  deeds: (id: string, signal?: AbortSignal) => callBackend<Deeds>(person(id) + '/deeds', {signal}),
  deedsMonth: (id: string, month: string, signal?: AbortSignal) => callBackend<DeedsMonth>(person(id) + '/deeds/' + encodeURIComponent(month), {signal}),
  deedImage: (id: string, sha: string, signal?: AbortSignal) => callBackend<{mime: string; data: string}>(person(id) + '/deeds/image/' + encodeURIComponent(sha), {signal}),
};

// ── 实际怎么做：本机加工好的成交、持仓、发言三张表，按月看 ──
export type TradeLevel = 'A' | 'B' | 'C';
export interface DeedTrade {
  date: string; time: string | null; code: string | null; name: string; side: 'buy' | 'sell' | null;
  price: number | null; qty: number | null; amount: number | null; level: TradeLevel; source: 'deal' | 'inferred';
  business: string; image: string | null; note: string | null;
}
export interface DeedHolding { code: string | null; name: string; qty: number | null; image: string | null }
export interface DeedPost { time: string; title: string; text: string; url: string | null; summaryOnly: boolean }
export interface DeedDay { date: string; holdout: boolean; trades: DeedTrade[]; holdings: DeedHolding[] | null; posts: DeedPost[] }
export interface DeedMonth { month: string; deal: number; inferred: number; doubtful: number; snapshots: number; posts: number }
export type Deeds = {available: false} | {
  available: true; trainTo: string | null; holdoutFrom: string | null;
  /** false：本机没有原料，读的是随仓库公开的精简表（不带原图） */
  rawImages?: boolean;
  sourceLevels?:Record<"deal"|"inferred",Record<TradeLevel,number>>;
  totals: {trades: number; deal: number; inferred: number; byLevel: Record<TradeLevel, number>; dealDays: number; snapshotDays: number; postDays: number};
  span: {from: string; to: string} | null; months: DeedMonth[]; focus: string | null;
};
export type DeedsMonth = {available: false} | {available: true; month: string; days: DeedDay[]};

/** 可信等级的说明，页面上的标签和提示共用 */
export const LEVEL_NOTE: Record<TradeLevel, string> = {
  A: '交割单原图各项齐全，价格落在当天高低价之间，价×量与金额对得上',
  B: '交割单原图缺一项（没有金额列，或日期按发帖日推定），其余都核对过',
  C: '识别存疑，或由前后两天的持仓截图相减推算（看不到成交价和日内回转）',
};

/** 筛选：默认只看交割单里核对过的（A / B），可切到全部 */
export function visibleTrades(trades: readonly DeedTrade[], all: boolean): DeedTrade[] {
  return all ? [...trades] : trades.filter(t => t.source === 'deal' && t.level !== 'C');
}

/** 月份前后翻：只在有记录的月份之间走 */
export function stepMonth(months: readonly DeedMonth[], current: string, step: -1 | 1): string | null {
  const i = months.findIndex(m => m.month === current);
  return i < 0 ? null : months[i + step]?.month ?? null;
}

// ── 跟他练：先猜再看。写的内容只存这台电脑的浏览器，不发给服务，更不进 AI ──
interface ResponseFields { stageId: string; judgment: string; plan: string; at: string }
export interface DrillGuess extends ResponseFields { first?:ResponseFields; refId?:string; refStageId?:string }
function isResponse<T extends Partial<ResponseFields>>(g?:T|null):g is T&ResponseFields{
  return !!g&&typeof g.stageId==="string"&&typeof g.judgment==="string"&&typeof g.plan==="string"&&typeof g.at==="string";
}
function fields(g:ResponseFields){return {stageId:g.stageId,judgment:g.judgment,plan:g.plan,at:g.at};}
export function lockDrill(prior:DrillGuess|null,guess:DrillGuess,entry?:JournalEntry):DrillGuess{
  return {...fields(guess),first:fields(prior?.first??prior??guess),refId:prior?.refId??entry?.id,refStageId:prior?.refStageId??entry?.reading.stageId};
}
const drillKey = (mentorId: string, date: string) => `askill-mentor-drill:${mentorId}:${date}`;
export function readDrill(mentorId: string, date: string): DrillGuess | null {
  try {
    const raw = JSON.parse(storageGet(drillKey(mentorId, date)) ?? 'null') as Partial<DrillGuess> | null;
    if(!isResponse(raw))return null;
    return {...fields(raw),...(isResponse(raw.first)?{first:fields(raw.first)}:{}),
      ...(typeof raw.refId==="string"?{refId:raw.refId}:{}),...(typeof raw.refStageId==="string"?{refStageId:raw.refStageId}:{})};
  } catch { return null; }
}
export function writeDrill(mentorId: string, date: string, guess: DrillGuess) {
  storageSet(drillKey(mentorId, date), JSON.stringify(guess));
}

// ── 正文怎么摆（只动版式，不改一个字）──
const SENTENCE = /[^。！？!?]+[。！？!?]+[”」』）)]*|[^。！？!?]+$/g;
export function sentences(text: string): string[] {
  return (text.match(SENTENCE) ?? []).map(s => s.trim()).filter(Boolean);
}

const ORDINALS = '一二三四五六七八九十';
export type ProseBlock = {kind: 'lead' | 'line'; text: string} | {kind: 'list'; items: string[]};
/**
 * 一整段手记 → 导语 + 逐句成行；「一，…二，…三，…」这种枚举拆成带序号的条目（序号从「一」起连续、至少两条才拆）。
 * 最后一条只到它的第一个句号，后面的话回到正文。拆不出来就只有句子。
 */
export function proseBlocks(text: string): ProseBlock[] {
  const marks: {at: number; end: number}[] = [];
  for (const m of text.matchAll(/(^|[。；;！？!?：:\s])([一二三四五六七八九十])[，、．.：:]/g)) {
    if (m[2] !== ORDINALS[marks.length]) continue;
    marks.push({at: m.index + m[1]!.length, end: m.index + m[0].length});
  }
  const lines = (part: string): ProseBlock[] => sentences(part).map(s => ({kind: 'line', text: s}));
  let blocks: ProseBlock[];
  if (marks.length >= 2) {
    const items = marks.map((mark, i) => text.slice(mark.end, marks[i + 1]?.at ?? text.length).trim());
    const tail = sentences(items[items.length - 1]!);
    items[items.length - 1] = tail[0] ?? '';
    const clean = items.map(item => item.replace(/[；;]$/, '')).filter(Boolean);
    blocks = clean.length >= 2
      ? [...lines(text.slice(0, marks[0]!.at)), {kind: 'list', items: clean}, ...lines(tail.slice(1).join(''))]
      : lines(text);
  } else blocks = lines(text);
  if (!blocks.length) return text.trim() ? [{kind: 'lead', text: text.trim()}] : [];
  if (blocks[0]!.kind === 'line') blocks[0] = {kind: 'lead', text: (blocks[0] as {text: string}).text};
  return blocks;
}

/** 一句话 → 文字、数字、股票名三种片段。股票名长的先配，免得「中电鑫龙」被「鑫龙」截走 */
export type ProsePart = {kind: 'text' | 'num' | 'stock'; text: string};
export function proseParts(text: string, stocks: readonly string[] = []): ProsePart[] {
  const names = [...new Set(stocks)].filter(n => n.length >= 2).sort((a, b) => b.length - a.length);
  const escaped = names.map(n => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp('(' + (escaped.length ? escaped.join('|') : '(?!)') + ')|' + '(\\d+(?:[.:\\-/]\\d+)*%?)', 'g');
  const out: ProsePart[] = [];
  let last = 0;
  for (const m of text.matchAll(pattern)) {
    if (!m[0]) continue;
    if (m.index > last) out.push({kind: 'text', text: text.slice(last, m.index)});
    out.push({kind: m[1] ? 'stock' : 'num', text: m[0]});
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({kind: 'text', text: text.slice(last)});
  return out;
}

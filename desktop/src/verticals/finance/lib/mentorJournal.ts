import { backend, callBackend, selectedAiRuntime } from './backend';
import { parseBatch } from './symbolSearch';

export type ModeFit = '条件齐' | '差一步' | '不适用';
export interface JournalReading {
  /** 开口第一句；旧版手记没有 */
  line?: string;
  stageId: string;
  stageWhy: string;
  core: string;
  modes: {modeId: string; fit: ModeFit; have: string[]; lack: string[]}[];
  watch: {stock: string; modeId: string; why: string; need: string; drop: string}[];
  plan: {better: string; asExpected: string; worse: string};
  avoid: string;
  journal: string;
  review?: string;
  /** 上一篇的三套预案里今天走的是哪一套（他自己的对账结论；三套都没对上是 none）。早先的手记没有这一项 */
  reviewHit?: 'better' | 'asExpected' | 'worse' | 'none';
}
export interface JournalEntry {
  id: string;
  mentorId: string;
  date: string;
  slot: string;
  asOf: string;
  frameId: string;
  generatedAt: string;
  reading: JournalReading;
  /** 成稿里没在当日数据中找到的数字 */
  unverified: string[];
  /** 生成时缺了哪些资料、为什么 */
  gaps: string[];
  edition: string;
  /** 盯的票 → 代码 */
  watchCodes?: Record<string, string>;
}
export interface JournalDay { date: string; versions: number; latest: JournalEntry }
export interface JournalPersona {
  name: string;
  edition: string;
  stages: {id: string; name: string}[];
  modes: {id: string; title: string}[];
  /** 防守打法（止损、减仓、空仓等待）的编号；旧接口没有这一项 */
  defend?: string[];
}
export type JournalList = {available: false} | {available: true; persona: JournalPersona; days: JournalDay[]};

const path = (id: string) => '/mentors/' + encodeURIComponent(id) + '/journal';

export function readJournal(id: string, signal?: AbortSignal) {
  return callBackend<JournalList>(path(id), {signal});
}
/** 不给交易日就写最近一个有盘面的交易日。没接入 AI 时这里直接抛错，不发请求。 */
export function writeJournal(id: string, date: string | undefined, signal?: AbortSignal) {
  return callBackend<{entry: JournalEntry; versions: number}>(path(id), {
    method: 'POST', signal, body: JSON.stringify({...(date ? {date} : {}), ...selectedAiRuntime()}),
  });
}

// ── 以下只管怎么摆，不改手记内容 ──

/** 常用打法的标题往往带括号或冒号后的补充；徽章和模式带只放前半截，全名留给悬停和展开区 */
export function shortModeTitle(title: string): string {
  const cut = title.split(/[（(：:]/)[0]!.trim();
  return cut.length >= 2 ? cut : title;
}

/** 默认展开哪条打法：按档案顺序第一条「差一步」或「条件齐」的；都不适用就第一条 */
export function defaultMode<T extends {fit: ModeFit}>(modes: T[]): T | undefined {
  return modes.find(m => m.fit !== '不适用') ?? modes[0];
}

/** 第一句和其余：定性带里第一句当结论，其余当依据 */
export function leadSentence(text: string): [string, string] {
  const end = text.search(/[。！？!?]/);
  return end < 0 || end >= text.length - 1 ? [text, ''] : [text.slice(0, end + 1), text.slice(end + 1).trim()];
}

const codeCache = new Map<string, string>();
/** 手记里只有股票名；用站内的「找标的」把名称对成代码，只认名称完全一致的 A 股。查不到的不在返回里。 */
export async function resolveWatchCodes(names: string[], signal?: AbortSignal): Promise<Record<string, string>> {
  const missing = [...new Set(names)].filter(n => !codeCache.has(n));
  if (missing.length) {
    const reply = parseBatch(await backend.runTool<unknown>('search', {queries: missing}, signal));
    if (reply.ok) for (const item of reply.items) {
      const clean = (s: string) => s.replace(/\s+/g, '');
      if (item.pick && item.pick.market === 'CN' && clean(item.pick.name) === clean(item.query)) codeCache.set(item.query, item.pick.symbol);
    }
  }
  return Object.fromEntries(names.flatMap(n => codeCache.has(n) ? [[n, codeCache.get(n)!]] : []));
}

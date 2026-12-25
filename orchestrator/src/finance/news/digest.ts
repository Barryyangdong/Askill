/**
 * 消息解读:一段时间的快讯 → 模型提炼 3–6 条要点,每条带 [消息:N] 引用,程序逐条核对后才收。
 *
 * 核对(不过就把问题清单交回模型重写一次,还不过就拒收,不给半成品):
 *   - 每条要点至少引用一条;引用的编号必须在本次资料包里
 *   - 要点里的数字必须原样出现在它引用的快讯里(不许自己算、估、编)
 *   - 不许出现买卖 / 仓位 / 目标价 / 推荐类说法
 * 每次生成存成新版本(用户数据的 `news-digest` 文档,一天一份,默认在 <dataRoot>/news/digest-<day>.json),不覆盖旧的。
 * 资料包只有公开快讯和程序打的标签,不含自选、持仓。
 */
import crypto from "node:crypto";
import { agentTurnFor, ServiceError, type ServiceContext } from "../../service.ts";
import { renderPromptWithRef } from "../../prompt_catalog.ts";
import { clockOf } from "../shortline/intraday.ts";
import { decorate, dictOf, marketOf, type DeskItem } from "./desk.ts";
import { archiveBetween, prevTradingDay } from "./review.ts";
import type { DigestBullet, DigestVersion, DigestWindow } from "../contract/news.ts";
import { dateFormat } from "../../intl_cache.ts";
import { declareDocKind, userStore } from "../../user_store.ts";

export const DIGEST_WINDOWS: Record<DigestWindow, { label: string }> = {
  pre: { label: "盘前（上一交易日收盘到今天开盘）" },
  session: { label: "盘中（09:30 到 15:00）" },
  all: { label: "上一交易日收盘到现在" },
};
export type { DigestBullet, DigestVersion, DigestWindow } from "../contract/news.ts";
const PACK_MAX = 60;
const FORBIDDEN = /买入|卖出|加仓|减仓|建仓|清仓|仓位|目标价|止损|止盈|建议关注|值得关注|值得布局|可以参与|推荐|看涨|看跌|利好|利空/;

export interface PackLine { n: number; id: string; time: string; source: string; title: string; url: string; text: string }

/** `prev` 是上一个交易日(按交易日历数,长假不从中间切开;见 review.ts 的 prevTradingDay) */
export function windowRange(day: string, w: DigestWindow, now: string, prev: string): { from: string; to: string } {
  const since = `${prev} 15:00:00`;
  if (w === "pre") return { from: since, to: `${day} 09:30:00` };
  if (w === "session") return { from: `${day} 09:30:00`, to: `${day} 15:00:00` };
  return { from: since, to: now };
}

const stockText = (s: DeskItem["stocks"][number]) => `${s.name}${s.pct !== null ? `(${s.pct > 0 ? "+" : ""}${s.pct.toFixed(2)}%${s.limit_up ? " 涨停" : ""})` : s.limit_up ? "(涨停)" : ""}`;

/** 选进资料包:要闻和带标签的优先,再按时间;最后按时间正序编号 */
export function buildPack(items: DeskItem[]): PackLine[] {
  const score = (it: DeskItem) => (it.important ? 2 : 0) + (it.themes.length || it.stocks.length ? 1 : 0) + it.also.length * 0.5;
  const chosen = [...items].sort((a, b) => score(b) - score(a) || b.time.localeCompare(a.time)).slice(0, PACK_MAX)
    .sort((a, b) => a.time.localeCompare(b.time));
  return chosen.map((it, i) => {
    const tags = [it.themes.length ? `题材:${it.themes.map((t) => t.name).join("、")}` : "", it.stocks.length ? `个股:${it.stocks.map(stockText).join("、")}` : ""].filter(Boolean).join(" ");
    const body = it.content && !it.content.startsWith(it.title) ? `｜${it.content.slice(0, 160)}` : it.content ? `｜${it.content.slice(it.title.length, it.title.length + 160)}` : "";
    return { n: i + 1, id: it.id, time: it.time, source: it.source, title: it.title, url: it.url, text: `[消息:${i + 1}] ${it.time.slice(5, 16)} ${it.source}｜${it.title}${body}${tags ? `｜${tags}` : ""}` };
  });
}

const NUM = /\d+(?:[.,]\d+)*(?:\.\d+)?/g;
const norm = (s: string) => s.replace(/,/g, "");

export function verifyDigest(text: string, pack: PackLine[]): { bullets: DigestBullet[]; errors: string[] } {
  const byN = new Map(pack.map((p) => [p.n, p]));
  const errors: string[] = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const bullets: DigestBullet[] = [];
  for (const line of lines) {
    if (!/^[-•*]\s*/.test(line)) { errors.push(`有一行不是以「- 」开头的要点：${line.slice(0, 30)}`); continue; }
    const body = line.replace(/^[-•*]\s*/, "");
    const cites = [...body.matchAll(/\[消息[:：](\d+)\]/g)].map((m) => Number(m[1]));
    const label = `「${body.slice(0, 24)}…」`;
    if (!cites.length) { errors.push(`${label}没有标引用编号`); continue; }
    const unknown = cites.filter((n) => !byN.has(n));
    if (unknown.length) { errors.push(`${label}引用了不存在的编号 ${unknown.join("、")}`); continue; }
    if (FORBIDDEN.test(body)) errors.push(`${label}出现了买卖、推荐或利好利空类说法（${body.match(FORBIDDEN)![0]}）`);
    const plain = body.replace(/\[消息[:：]\d+\]/g, "");
    const source = norm(cites.map((n) => byN.get(n)!.text.replace(/^\[消息:\d+\]\s*/, "")).join("\n"));
    const missing = [...plain.matchAll(NUM)].map((m) => norm(m[0])).filter((x) => !source.includes(x));
    if (missing.length) errors.push(`${label}里的数字 ${[...new Set(missing)].join("、")} 在它引用的快讯里找不到`);
    bullets.push({ text: plain.trim(), cites: [...new Set(cites)] });
  }
  if (!bullets.length && !errors.length) errors.push("没有写出任何要点");
  if (bullets.length > 8) errors.push(`要点写了 ${bullets.length} 条，最多 6 条`);
  return { bullets, errors };
}

/** 一天一份 `{versions:[…]}`,编号 `digest-<日期>`,每天留最近 50 个版本 */
declareDocKind("news-digest", { dir: "news" });
const DIGEST_KEEP = 50;
const versionsOf = (text: string | null | undefined): DigestVersion[] => {
  if (!text) return [];
  try { const v = JSON.parse(text) as { versions?: DigestVersion[] }; return Array.isArray(v.versions) ? v.versions : []; } catch { return []; }
};
export async function readDigests(ctx: Pick<ServiceContext, "dataRoot">, day: string): Promise<DigestVersion[]> {
  try { return versionsOf((await userStore(ctx.dataRoot).docs.get("news-digest", `digest-${day}`))?.body); } catch { return []; }
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export async function newsDigestView(ctx: ServiceContext, query: Record<string, string>): Promise<{ day: string; versions: DigestVersion[] }> {
  const day = query.day ?? clockOf(new Date()).day;
  if (!DAY.test(day)) throw new ServiceError("bad_query", "day 要写成 YYYY-MM-DD");
  return { day, versions: (await readDigests(ctx, day)).slice().reverse() };
}

export async function newsDigestAct(ctx: ServiceContext, body: unknown, signal: AbortSignal,
  turnOf: typeof agentTurnFor = agentTurnFor): Promise<DigestVersion> {
  const b = (body && typeof body === "object" ? body : {}) as { action?: unknown; day?: unknown; window?: unknown; llm?: unknown; executionMode?: unknown };
  if (b.action !== "start") throw new ServiceError("bad_action", "action 只能是 start");
  const clock = clockOf(new Date());
  const day = typeof b.day === "string" ? b.day : clock.day;
  if (!DAY.test(day) || day > clock.day) throw new ServiceError("bad_query", "day 要写成 YYYY-MM-DD,且不能是未来的日子");
  const window = (typeof b.window === "string" && b.window in DIGEST_WINDOWS ? b.window : "all") as DigestWindow;
  // 没接 AI 就别白取一遍数
  const agent = await turnOf(ctx, { llm: b.llm, executionMode: b.executionMode });
  const now = day === clock.day ? `${day} ${dateFormat("en-GB", { timeZone: "Asia/Shanghai", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(new Date())}` : `${day} 23:59:59`;
  const { prev } = await prevTradingDay(ctx, day, signal);
  const { from, to } = windowRange(day, window, now, prev);
  const raw = archiveBetween(ctx, from, to);
  if (!raw.length) throw new ServiceError("no_news", `${DIGEST_WINDOWS[window].label}这段时间没有快讯存档，没有可解读的`);
  const market = await marketOf(ctx, day, signal);
  const pack = buildPack(decorate(raw, dictOf(ctx, day, market), market));
  let retry = "";
  let last: { bullets: DigestBullet[]; errors: string[] } = { bullets: [], errors: [] };
  let ref = "";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const prompt = renderPromptWithRef("finance.news.digest", { day, window: DIGEST_WINDOWS[window].label, pack: pack.map((p) => p.text).join("\n"), retry });
    ref = prompt.ref;
    const reply = await agent.turn(prompt.text, `news-digest-${crypto.randomUUID()}`, signal);
    last = verifyDigest(reply, pack);
    if (!last.errors.length) {
      const version: DigestVersion = {
        id: crypto.randomUUID(), at: new Date().toISOString(), day, window, window_label: DIGEST_WINDOWS[window].label,
        brain: agent.brain, prompt_ref: ref, attempts: attempt, bullets: last.bullets,
        pack: pack.map(({ text: _text, ...rest }) => rest),
      };
      // 原子追加:同时生成完的两版都留下
      await userStore(ctx.dataRoot).docs.update("news-digest", `digest-${day}`, (cur) => ({ body: JSON.stringify({ versions: [...versionsOf(cur), version].slice(-DIGEST_KEEP) }), result: null }));
      return version;
    }
    retry = `【上一稿没通过核对，请改正后重写全部要点】\n${last.errors.map((e) => `- ${e}`).join("\n")}\n`;
  }
  throw new ServiceError("digest_rejected", `模型写了两稿都没通过核对，这次不收：${last.errors.slice(0, 3).join("；")}`);
}

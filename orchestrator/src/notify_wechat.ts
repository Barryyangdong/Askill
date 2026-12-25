/**
 * **提醒发到微信**(通用机制):走微信官方给智能助手开的接口(微信里叫「微信 ClawBot」),消息出现在它自己的聊天窗口里。
 *
 * 怎么接上:页面要一张二维码 → 用户用手机微信扫、在手机上确认 → 拿到专属的收发凭据 →
 * 用户在微信里跟它说第一句话(微信规定:对方先开口才能发)→ 之后提醒就能发过去。
 *
 * 微信定的两条限制,界面和回执里都要原样说给用户:
 * 🔴 用户超过 24 小时没跟它说话,就发不过去;
 * 🔴 用户每说一次话,之后最多主动发 10 条。
 * 所以记着「上次说话的时刻」和「这一轮已经发了几条」;发不了时不硬发,如实说原因,用户回一句话就续上。
 *
 * 🔴 微信回「成功」不等于送到了:真送出去的回应里带消息编号(message_id),只有 `{"ret":0}` 的那种手机上什么都收不到。
 *    2026-08 起官方仓库里有几十例(Tencent/openclaw-weixin 的 #268、#425、#461),跟着那个微信号走,过几小时到几周自己恢复;
 *    第一次扫码接上的都正常,同一个微信重复扫码的几乎都中。所以:没带编号的一律算没送到,照实写;
 *    不劝用户重新扫码;网页停住时后台替它把码问到底(follow),不让人因为没接成再扫一次。
 * 🔴 一个微信只能接一个智能体:在这里接上,原来接着别处的会被顶掉。扫码前要说清楚。
 *
 * 🔴 收发凭据就是用户的微信通道(拿到它就能往他的微信里发消息):只存在本机数据目录里(仅当前用户可读),
 *    接口从不回显;错误信息里不带凭据。
 * 🔴 接口主机只认 weixin.qq.com 下的:对方回的跳转主机、收发主机都要过这道检查,不让它把请求带到别处去。
 *
 * 收消息:接着微信时后台一直挂着一个长轮询(没有新消息时对方一直挂着,到时限算一次空转)。双进程形态在后台进程里挂,
 * 单进程形态由本机服务自己挂;程序没开着就不取,下次打开从上次的位置接着取。
 * 只认绑定的本人发来的话;收到就把这一轮续上,并回一句回执(一分钟最多一句,不调模型)。
 */
import crypto from "node:crypto";

import { registerBackgroundService } from "./background_services.ts";
import { PRODUCT_NAME, PRODUCT_SLUG } from "./brand.ts";
import { ServiceError, type ServiceContext } from "./service.ts";
import { declareDocKind, userStore } from "./user_store.ts";

/** notify/wechat.json(收发凭据和这一轮的计数)、notify/wechat-pending.json(扫码中的那张码) */
declareDocKind("notify-wechat", { dir: "notify", sealed: true });
const KIND = "notify-wechat";
const BINDING = "wechat";
const PENDING = "wechat-pending";

const HOST = "https://ilinkai.weixin.qq.com";
const VERSION = [2, 4, 10] as const;
const INFO = { channel_version: `${VERSION.join(".")}/${PRODUCT_SLUG.toLowerCase()}-notify-1.0`, bot_agent: `${PRODUCT_SLUG}Notify/1.0` };
/** 用户说一次话之后能主动发多久、几条(微信定的) */
export const WECHAT_WINDOW_MS = 24 * 3600_000;
export const WECHAT_ROUND = 10;
/** 码过没过期听微信的(一张大约管两分钟);一直没听到它说过期,页面到这个时刻也换一张 */
const QR_TTL_MS = 3 * 60_000;
/** 一分钟内重新打开还是刚才那一张:截了图正要去微信里扫的人,手里那张不能被顶掉 */
const QR_REUSE_MS = 60_000;
/** 十分钟里最多要这么多张码(页面开着时每两分钟自己换一张;再多就是在刷) */
const QR_BURST = 12;
const QR_BURST_MS = 10 * 60_000;
/** 扫码中的状态最多留这么久(用户扫完在手机上确认、填数字的时间) */
const PENDING_TTL_MS = 8 * 60_000;
/** 页面问「扫了没有」时,这边替它在微信那边最多等这么久 */
const STATUS_WAIT_MS = 15_000;
/** 取消息的长轮询:没有新消息时对方会一直挂着 */
const UPDATES_WAIT_MS = 38_000;
const SEND_WAIT_MS = 12_000;
/** 回执一分钟最多一句:用户连着说几句话不连着回,省着用这一轮的条数 */
const REPLY_GAP_MS = 60_000;
/** 这一轮只剩这么几条、或离到期不到这么久时,在消息末尾提醒回一句话 */
const HINT_LEFT = 2;
const HINT_SOON_MS = 3 * 3600_000;

export interface WechatBinding {
  version: 1;
  token: string;
  bot: string | null;
  /** 收发主机(微信分配的) */
  base: string;
  /** 发给谁:扫码的那个微信 */
  user: string;
  bound_at: string;
  /** 取消息的位置 */
  cursor: string;
  /** 最近一条来信带的会话记号,发消息要带上 */
  context: string | null;
  /** 用户上次在微信里说话的时刻;null = 接上后还没说过话(这时还不能发) */
  last_in_at: string | null;
  /** 上次说话之后已经主动发了几条 */
  sent: number;
  /** 上次回执的时刻 */
  replied_at?: string;
  last_ok_at?: string;
  last_error?: string;
  last_error_at?: string;
  /** 用户先停一阵:提醒不往微信发,接入留着。再打开不用重新扫码(反复扫码容易让微信几天都不送消息) */
  off?: true;
  /** 微信那边不认这次接入了(用户在微信里解除了,或凭据失效):要重新扫码。写的是给用户看的原因 */
  broken?: string;
}
/** 扫码中的那张码:`qrcode` 是问「扫了没有」用的编号,`qr` 是画成二维码的内容 */
interface Pending { qrcode: string; qr: string; host: string; started_at: string }

export interface WechatDeps { fetch?: typeof fetch; now?: () => Date; /** 网页停住多久后后台接手、隔多久问一次(单测调快) */ follow?: { quietMs: number; gapMs: number } }

class WechatError extends Error {
  readonly timeout: boolean;
  constructor(message: string, timeout = false) { super(message); this.timeout = timeout; }
}

/** 只认 weixin.qq.com 下的 https 主机;不合规返回 null */
export function wechatHost(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw) return null;
  let u: URL;
  try { u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.port || !/^(?:[a-z0-9-]+\.)+weixin\.qq\.com$/.test(u.hostname)) return null;
  return `https://${u.hostname}`;
}

function headers(token: string | undefined, post: boolean): Record<string, string> {
  return {
    "iLink-App-Id": "bot",
    "iLink-App-ClientVersion": String(VERSION[0] << 16 | VERSION[1] << 8 | VERSION[2]),
    ...(post ? { "Content-Type": "application/json", AuthorizationType: "ilink_bot_token", "X-WECHAT-UIN": Buffer.from(String(crypto.randomInt(0, 2 ** 32))).toString("base64") } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

/** 调一次微信接口。`body` 不给 = GET。到时限没回 = timeout(长轮询的正常空转) */
async function call(base: string, path: string, o: { body?: unknown; token?: string; waitMs: number; signal?: AbortSignal }, deps: WechatDeps): Promise<Record<string, unknown>> {
  const host = wechatHost(base);
  const name = path.split("?")[0];
  if (!host) throw new WechatError("微信接口的主机不对");
  const timer = AbortSignal.timeout(o.waitMs);
  let res: Response;
  try {
    res = await (deps.fetch ?? fetch)(`${host}/ilink/bot/${path}`, {
      method: o.body === undefined ? "GET" : "POST", headers: headers(o.token, o.body !== undefined),
      ...(o.body === undefined ? {} : { body: JSON.stringify(o.body) }),
      redirect: "error", signal: o.signal ? AbortSignal.any([timer, o.signal]) : timer,
    });
  } catch (e) {
    if (timer.aborted || (e instanceof Error && e.name === "TimeoutError")) throw new WechatError(`微信接口 ${name} 到时限没回`, true);
    throw new WechatError(`连不上微信接口 ${name}`);
  }
  if (!res.ok) throw new WechatError(`微信接口 ${name} 回了 ${res.status}`);
  let text = "";
  try { text = await res.text(); } catch { if (timer.aborted) throw new WechatError(`微信接口 ${name} 到时限没回`, true); throw new WechatError(`微信接口 ${name} 没读完`); }
  if (!text) return {};
  try { const j = JSON.parse(text) as unknown; return j && typeof j === "object" && !Array.isArray(j) ? j as Record<string, unknown> : {}; }
  catch { throw new WechatError(`微信接口 ${name} 回的不是 JSON`); }
}

const docs = (dataRoot: string) => userStore(dataRoot).docs;
const text = (v: unknown) => JSON.stringify(v, null, 1) + "\n";
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

function parseBinding(body: string | null): WechatBinding | null {
  if (!body) return null;
  let raw: unknown;
  try { raw = JSON.parse(body); } catch { return null; }
  if (!isObj(raw) || !str(raw.token) || !str(raw.user)) return null;
  const base = wechatHost(raw.base);
  if (!base) return null;
  const time = (v: unknown) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : undefined);
  return {
    version: 1, token: raw.token as string, bot: str(raw.bot), base, user: raw.user as string, bound_at: time(raw.bound_at) ?? new Date(0).toISOString(),
    cursor: typeof raw.cursor === "string" ? raw.cursor : "", context: str(raw.context), last_in_at: time(raw.last_in_at) ?? null,
    sent: Number.isInteger(raw.sent) && (raw.sent as number) >= 0 ? raw.sent as number : 0,
    ...(time(raw.replied_at) ? { replied_at: time(raw.replied_at) } : {}),
    ...(time(raw.last_ok_at) ? { last_ok_at: time(raw.last_ok_at) } : {}),
    ...(str(raw.last_error) && time(raw.last_error_at) ? { last_error: raw.last_error as string, last_error_at: time(raw.last_error_at) } : {}),
    ...(raw.off === true ? { off: true as const } : {}),
    ...(str(raw.broken) ? { broken: raw.broken as string } : {}),
  };
}

export async function wechatBinding(dataRoot: string): Promise<WechatBinding | null> {
  return parseBinding((await docs(dataRoot).get(KIND, BINDING))?.body ?? null);
}

/**
 * 原子地改绑定;没有绑定时 `fn` 不会被调用,返回 null。`fn` 什么都没改就不写。
 * 给了 `token`:只改这一次接入的 —— 断开后马上重新扫码的话,旧的那次还在路上的收发结果不写到新的上面(这时也返回 null)。
 */
function mutate<T>(dataRoot: string, fn: (b: WechatBinding) => T, token?: string): Promise<T | null> {
  return docs(dataRoot).update(KIND, BINDING, (cur) => {
    const b = parseBinding(cur);
    if (!b || (token !== undefined && b.token !== token)) return { result: null };
    const before = text(b);
    const result = fn(b);
    const after = text(b);
    return after === before ? { result } : { body: after, result };
  });
}

/** 微信现在的状态(给页面看的,不含凭据) */
export interface WechatStatus {
  /** waiting = 扫码接上了,还没在微信里说过话;active = 能发;paused = 要回一句话才能接着发;broken = 要重新扫码 */
  state: "waiting" | "active" | "paused" | "broken";
  /** false = 用户先停着,提醒不往微信发 */
  enabled: boolean;
  bound_at: string;
  /** active 时:最晚能发到什么时候 */
  until: string | null;
  /** active 时:这一轮还能发几条 */
  remaining: number;
  /** paused / broken 时给用户看的原因 */
  reason: string | null;
  last_ok_at: string | null;
  last_error: string | null;
  last_error_at: string | null;
}

const PAUSED_WINDOW = "超过 24 小时没在微信里跟它说话，微信不让发了。去微信里回它一句话就续上。";
const PAUSED_ROUND = "微信这一轮不让再发了（最多 10 条）。去微信里回它一句话就续上。";
const WAITING = "还没在微信里跟它说过话。去微信里找到「微信 ClawBot」，给它发一句话。";

/** 现在能不能发;不能发时给原因 */
function gate(b: WechatBinding, now: number): { state: WechatStatus["state"]; reason: string | null } {
  if (b.broken) return { state: "broken", reason: b.broken };
  if (!b.last_in_at) return { state: "waiting", reason: WAITING };
  if (now - Date.parse(b.last_in_at) >= WECHAT_WINDOW_MS) return { state: "paused", reason: PAUSED_WINDOW };
  if (b.sent >= WECHAT_ROUND) return { state: "paused", reason: PAUSED_ROUND };
  return { state: "active", reason: null };
}

export function wechatStatusOf(b: WechatBinding, now = new Date()): WechatStatus {
  const g = gate(b, now.getTime());
  const active = g.state === "active";
  return {
    state: g.state, enabled: !b.off, bound_at: b.bound_at, reason: g.reason,
    until: active ? new Date(Date.parse(b.last_in_at!) + WECHAT_WINDOW_MS).toISOString() : null,
    remaining: active ? WECHAT_ROUND - b.sent : 0,
    last_ok_at: b.last_ok_at ?? null, last_error: b.last_error ?? null, last_error_at: b.last_error_at ?? null,
  };
}

export async function wechatStatus(dataRoot: string, now = new Date()): Promise<WechatStatus | null> {
  const b = await wechatBinding(dataRoot);
  return b ? wechatStatusOf(b, now) : null;
}

// ---------------------------------------------------------------- 接上

/** 最近向微信要码的时刻、正在要的那一次(按数据目录记,只在本进程里) */
const asked = new Map<string, number[]>();
const starting = new Map<string, Promise<{ qr: string; expires_at: string }>>();

/**
 * 要一张码。返回的 `qr` 是要画成二维码的内容(一个微信的网址),不是图片。
 * - 一分钟内又要(页面刚关又开、开发模式下组件挂两次):回刚才那一张,不向微信多要;
 * - 同时到的几次(连点、开了两个页面)只向微信要一次,都拿这一张;
 * - 十分钟里要得太多就先不给:每一张都是向微信发的一次请求,刷得太勤会被微信限住。
 */
export function wechatStart(dataRoot: string, deps: WechatDeps = {}): Promise<{ qr: string; expires_at: string }> {
  const going = starting.get(dataRoot);
  if (going) return going;
  const p = startOnce(dataRoot, deps).finally(() => { if (starting.get(dataRoot) === p) starting.delete(dataRoot); });
  starting.set(dataRoot, p);
  return p;
}

async function startOnce(dataRoot: string, deps: WechatDeps): Promise<{ qr: string; expires_at: string }> {
  const now = (deps.now ?? (() => new Date()))();
  const last = await pendingOf(dataRoot);
  if (last && Math.abs(now.getTime() - Date.parse(last.started_at)) < QR_REUSE_MS) return { qr: last.qr, expires_at: new Date(Date.parse(last.started_at) + QR_TTL_MS).toISOString() };
  const t = now.getTime();
  const recent = (asked.get(dataRoot) ?? []).filter((x) => Math.abs(t - x) < QR_BURST_MS);
  if (recent.length >= QR_BURST) throw new ServiceError("rate_limited", "换码换得太勤了，过几分钟再试");
  recent.push(t);
  asked.set(dataRoot, recent);
  let r: Record<string, unknown>;
  try { r = await call(HOST, "get_bot_qrcode?bot_type=3", { body: { local_token_list: [] }, waitMs: 12_000 }, deps); }
  catch (e) { throw new ServiceError("wechat_unreachable", e instanceof WechatError && e.timeout ? "微信那边没回应，过一会儿再试" : "这会儿连不上微信，过一会儿再试"); }
  const qrcode = str(r.qrcode), qr = str(r.qrcode_img_content);
  if (!qrcode || !qr || !wechatHost(qr)) throw new ServiceError("wechat_unreachable", "没要到二维码，过一会儿再试");
  await docs(dataRoot).put(KIND, PENDING, text({ qrcode, qr, host: HOST, started_at: now.toISOString() } satisfies Pending));
  void follow(dataRoot, qrcode, deps);
  return { qr, expires_at: new Date(now.getTime() + QR_TTL_MS).toISOString() };
}

/** 正在替网页跟着的那张码,网页上次来问是什么时候(按数据目录记,只在本进程里) */
const following = new Map<string, { asked: number }>();
const FOLLOW = { quietMs: 8_000, gapMs: 4_000 };

/**
 * 网页停住时替它把这张码问到底。在手机上接的人要切去微信里扫,网页多半就被系统挂起了;也有人扫完就把页面关掉。
 * 没人问的话,微信那边显示接上了、这边却没拿到凭据,用户只好再扫一次 —— 重复扫码正是最容易让微信收不到消息的做法。
 * 网页还在问的时候不插手;要填数字的停下来,等人回到网页上填,填对了再接着跟(他还要回微信里点一下)。
 */
async function follow(dataRoot: string, qrcode: string, deps: WechatDeps): Promise<void> {
  const { quietMs, gapMs } = deps.follow ?? FOLLOW;
  const began = Date.now();
  const mine = { asked: began };
  following.set(dataRoot, mine);
  for (;;) {
    await new Promise<void>((resolve) => { setTimeout(resolve, gapMs).unref?.(); });
    // 接上了、换了一张码、断开了、等得太久:都不用再问
    const now = await pendingOf(dataRoot).catch(() => null);
    if (now?.qrcode !== qrcode || Date.now() - began > PENDING_TTL_MS) break;
    // 网页正在问(一问要在微信那边挂十几秒),或刚问过:不插手
    if (polling.has(pollKey(dataRoot, false)) || polling.has(pollKey(dataRoot, true)) || Date.now() - mine.asked < quietMs) continue;
    const r = await pollOnce(dataRoot, undefined, deps, true).catch(() => null);
    if (r && r.status !== "wait" && r.status !== "scanned") break;
  }
  if (following.get(dataRoot) === mine) following.delete(dataRoot);
}
/** 网页来问过了:后台先不插手 */
function pageAsked(dataRoot: string): void { const f = following.get(dataRoot); if (f) f.asked = Date.now(); }

export type WechatPoll =
  /** none = 没在扫码;wait = 还没扫;scanned = 扫到了,等手机上确认;need_code = 手机上显示了数字,要填回来 */
  | { status: "none" | "wait" | "scanned" }
  | { status: "need_code"; wrong: boolean }
  /** expired = 这张码过期了(blocked:数字输错太多次),换一张;taken = 微信说这个微信已经接过了、不再给新凭据,而这边没有记录:要先在微信里解除 */
  | { status: "expired"; blocked: boolean }
  | { status: "taken" }
  | { status: "bound" };

async function pendingOf(dataRoot: string): Promise<Pending | null> {
  const body = (await docs(dataRoot).get(KIND, PENDING))?.body;
  if (!body) return null;
  try {
    const raw = JSON.parse(body) as unknown;
    if (!isObj(raw) || !str(raw.qrcode) || !str(raw.qr) || !wechatHost(raw.qr) || !wechatHost(raw.host) || !str(raw.started_at)) return null;
    return { qrcode: raw.qrcode as string, qr: raw.qr as string, host: wechatHost(raw.host)!, started_at: raw.started_at as string };
  } catch { return null; }
}

/** 正在问的那一次「扫了没有」(等扫码的、带着数字的各算一次;按数据目录记,只在本进程里) */
const polling = new Map<string, { code: string | undefined; p: Promise<WechatPoll> }>();
const pollKey = (dataRoot: string, withCode: boolean) => `${dataRoot}\n${withCode ? "code" : "wait"}`;

/**
 * 问一次「扫了没有」。扫码用的那张码记在本机数据里,请求里不带、也不接受主机。
 * 同一时刻只问一次(一次最多在微信那边挂 15 秒):页面开了几个、连点几下,都等这一次的结果。
 */
export function wechatPoll(dataRoot: string, code: string | undefined, deps: WechatDeps = {}): Promise<WechatPoll> {
  pageAsked(dataRoot);
  const key = pollKey(dataRoot, code !== undefined);
  const going = polling.get(key);
  if (going) return going.code === code ? going.p : Promise.reject(new ServiceError("rate_limited", "上一次填的数字还在核对，稍等一下"));
  const p = pollOnce(dataRoot, code, deps).finally(() => {
    if (polling.get(key)?.p === p) polling.delete(key);
    pageAsked(dataRoot);
  });
  polling.set(key, { code, p });
  if (code !== undefined) void p.then(async (r) => {
    if ((r.status !== "scanned" && r.status !== "wait") || following.has(dataRoot)) return;
    const now = await pendingOf(dataRoot);
    if (now) await follow(dataRoot, now.qrcode, deps);
  }).catch(() => undefined);
  return p;
}

/** `keep`:后台替网页问的那一次。码过期、要先解除这些要用户动手的结果不收走,留给网页回来时自己问到 */
async function pollOnce(dataRoot: string, code: string | undefined, deps: WechatDeps, keep = false): Promise<WechatPoll> {
  const now = (deps.now ?? (() => new Date()))();
  const pending = await pendingOf(dataRoot);
  // 没在扫码:接着的算接上了;断开着等重新扫的那一条不算(它还留着,是为了页面上说得出「要重新扫码」)
  if (!pending) { const b = await wechatBinding(dataRoot); return { status: b && !b.broken ? "bound" : "none" }; }
  const drop = async () => { if (!keep) await docs(dataRoot).remove(KIND, PENDING); };
  if (now.getTime() - Date.parse(pending.started_at) > PENDING_TTL_MS) { await drop(); return { status: "expired", blocked: false }; }
  // 这一问要在微信那边挂十几秒。回来时页面可能已经换过码了(关了又开、开了两个页面):那就什么都不动,让页面接着问新的那张
  const still = async () => (await pendingOf(dataRoot))?.qrcode === pending.qrcode;
  if (code !== undefined && !/^\d{1,12}$/.test(code)) throw new ServiceError("bad_request", "手机上显示的是几位数字，照着填");
  let r: Record<string, unknown>;
  try {
    r = await call(pending.host, `get_qrcode_status?qrcode=${encodeURIComponent(pending.qrcode)}${code ? `&verify_code=${encodeURIComponent(code)}` : ""}`, { waitMs: STATUS_WAIT_MS }, deps);
  } catch { return { status: "wait" }; }
  const status = typeof r.status === "string" ? r.status : "wait";
  if (status === "confirmed") {
    const token = str(r.bot_token), user = str(r.ilink_user_id);
    if (!token || !user) return { status: "wait" };
    const binding: WechatBinding = { version: 1, token, bot: str(r.ilink_bot_id), base: wechatHost(r.baseurl) ?? HOST, user,
      bound_at: now.toISOString(), cursor: "", context: null, last_in_at: null, sent: 0 };
    // 网页和后台可能同时问到这个结果:同一份凭据只存一次,后到的不把已经收到的话冲掉
    await docs(dataRoot).update(KIND, BINDING, (cur) => (parseBinding(cur)?.token === token ? { result: null } : { body: text(binding), result: null }));
    await docs(dataRoot).remove(KIND, PENDING);
    wake();
    return { status: "bound" };
  }
  if (status.includes("need_verifycode")) return { status: "need_code", wrong: !!code };
  if (status === "scaned") return { status: "scanned" };
  if (status === "scaned_but_redirect") {
    const host = wechatHost(r.redirect_host);
    if (host && await still()) await docs(dataRoot).put(KIND, PENDING, text({ ...pending, host } satisfies Pending));
    return { status: "scanned" };
  }
  if (status === "expired" || status === "verify_code_blocked") {
    if (!(await still())) return { status: "wait" };
    await drop();
    return { status: "expired", blocked: status === "verify_code_blocked" };
  }
  if (status === "binded_redirect") {
    if (!(await still())) return { status: "wait" };
    const b = await wechatBinding(dataRoot);
    if (b && !b.broken) { await docs(dataRoot).remove(KIND, PENDING); return { status: "bound" }; }
    await drop();
    return { status: "taken" };
  }
  return { status: "wait" };
}

/** 断开:删掉这边存的收发凭据。微信里的那个聊天窗口还在,要接别的智能体得在微信里解除 */
export async function wechatRemove(dataRoot: string): Promise<void> {
  await docs(dataRoot).remove(KIND, BINDING);
  await docs(dataRoot).remove(KIND, PENDING);
  wake();
}

/** 先停一阵 / 接着发:接入留着,不用重新扫码。没接微信时什么都不做 */
export async function wechatEnable(dataRoot: string, on: boolean): Promise<void> {
  await mutate(dataRoot, (b) => { if (on) delete b.off; else b.off = true; });
}

/** 在微信这一行上记一笔「这一条没发过来」和原因(排着队被放下的、等太久不再发的) */
export async function wechatNote(dataRoot: string, error: string, now = new Date()): Promise<void> {
  await mutate(dataRoot, (b) => { b.last_error = error; b.last_error_at = now.toISOString(); });
}

// ---------------------------------------------------------------- 发

export type WechatSent =
  | { ok: true }
  /** none = 没接微信;waiting / paused = 微信定的限制,回一句话就能发;broken = 要重新扫码;failed = 这一次没发出去 */
  | { ok: false; code: "none" | "waiting" | "paused" | "broken" | "failed"; error: string };

const UNDELIVERED = "微信收下了这一条，却没有送到你手机上。这是微信那边的问题，短的几小时、长的几天甚至更久才好。先别重新扫码，那样往往更久；等不及就再接一个飞书群、企业微信群或钉钉群。";
/** 回应里的消息编号:真送出去了才有 */
const hasId = (v: unknown) => (typeof v === "number" ? v > 0 : typeof v === "string" && v !== "" && v !== "0");

/**
 * 发一条文字。先占一条名额(原子地),再发;没送到就把名额还回去。
 * `hint`:快到限制时在末尾加一句「回一句话就不会断」(回执本身不加)。
 */
export async function wechatSend(dataRoot: string, body: string, opts: { hint?: boolean; deps?: WechatDeps } = {}): Promise<WechatSent> {
  const deps = opts.deps ?? {};
  const now = (deps.now ?? (() => new Date()))();
  const took = await mutate(dataRoot, (b) => {
    const g = gate(b, now.getTime());
    if (g.state !== "active") return { ok: false as const, state: g.state, reason: g.reason! };
    b.sent += 1;
    const left = WECHAT_ROUND - b.sent, until = Date.parse(b.last_in_at!) + WECHAT_WINDOW_MS;
    return { ok: true as const, b: { ...b }, soon: left < HINT_LEFT || until - now.getTime() < HINT_SOON_MS, left };
  });
  if (!took) return { ok: false, code: "none", error: "还没接微信" };
  if (!took.ok) return { ok: false, code: took.state === "waiting" ? "waiting" : took.state === "broken" ? "broken" : "paused", error: took.reason };
  const b = took.b;
  const tail = opts.hint !== false && took.soon ? `\n——\n${took.left > 0 ? `这一轮还能再发 ${took.left} 条。` : "这一轮发满了。"}回我任意一句话，提醒就不会断。` : "";
  const fail = async (error: string, more: (x: WechatBinding) => void = () => {}): Promise<WechatSent> => {
    await mutate(dataRoot, (x) => { x.sent = Math.max(0, x.sent - 1); x.last_error = error; x.last_error_at = now.toISOString(); more(x); }, b.token);
    return { ok: false, code: "failed", error };
  };
  let r: Record<string, unknown>;
  try {
    r = await call(b.base, "sendmessage", { token: b.token, waitMs: SEND_WAIT_MS, body: { msg: {
      from_user_id: "", to_user_id: b.user, client_id: `${PRODUCT_SLUG.toLowerCase()}-${crypto.randomBytes(8).toString("hex")}`, message_type: 2, message_state: 2,
      context_token: b.context, item_list: [{ type: 1, text_item: { text: body + tail } }] }, base_info: INFO } }, deps);
  } catch (e) { return fail(e instanceof WechatError && e.timeout ? "微信那边没回应" : "这会儿连不上微信"); }
  const ret = typeof r.ret === "number" ? r.ret : typeof r.errcode === "number" ? r.errcode : 0;
  if (ret === 0 && !hasId(r.message_id)) return fail(UNDELIVERED);
  if (ret === 0) { await mutate(dataRoot, (x) => { x.last_ok_at = now.toISOString(); delete x.last_error; delete x.last_error_at; }, b.token); return { ok: true }; }
  // 微信说这一轮不能发了(到期、发满、会话记号失效):记成发满,不再硬发,等用户回一句话
  if (ret === -2) {
    await mutate(dataRoot, (x) => { x.sent = WECHAT_ROUND; x.last_error = PAUSED_ROUND; x.last_error_at = now.toISOString(); }, b.token);
    return { ok: false, code: "paused", error: PAUSED_ROUND };
  }
  if (ret === -14) {
    const why = "微信那边已经断开了，要重新扫码接上。";
    await mutate(dataRoot, (x) => { x.broken = why; x.last_error = why; x.last_error_at = now.toISOString(); }, b.token);
    return { ok: false, code: "broken", error: why };
  }
  return fail(`微信没收这条消息（${ret}）`);
}

// ---------------------------------------------------------------- 收

/** 回执里要不要多说几行(垂类按名字登记:比如用户自己那几条规则此刻的状态)。不调模型;给 null 是撤掉 */
type Digest = (ctx: ServiceContext) => Promise<string[]>;
const digests = new Map<string, Digest>();
export function registerWechatDigest(id: string, fn: Digest | null): void { if (fn) digests.set(id, fn); else digests.delete(id); }
/** 回执里附的行数上限 */
const DIGEST_LINES = 14;
async function digestLines(ctx: ServiceContext): Promise<string[]> {
  const out: string[] = [];
  for (const fn of digests.values()) {
    try { out.push(...(await fn(ctx)).filter((l) => typeof l === "string" && l)); } catch { /* 这一家没取到:回执照发 */ }
  }
  return out.slice(0, DIGEST_LINES);
}

const FIRST = `接上了。${PRODUCT_NAME}的提醒会发到这里，电脑开着、${PRODUCT_NAME}在运行时才会发。\n微信规定：你超过 24 小时没跟我说话，或者我连着发满 10 条，就发不出来了。回我任意一句话就续上。`;
const MUTED_OFF = "微信这一路在设置里停着，提醒先不发过来。要接着收，去「设置 → 通知」把它打开。";
const RENEWED = `收到，续上了：接下来 24 小时内最多再发 ${WECHAT_ROUND - 1} 条提醒。`;

/**
 * 取一次消息并处理(一次长轮询)。返回:got = 这次有没有本人发来的话;stop = 不用再取了(没接、已断开)。
 * 只认绑定的本人;自己发出去的那些(message_type 2)不看。
 */
export async function wechatPull(ctx: ServiceContext, opts: { waitMs?: number; signal?: AbortSignal; deps?: WechatDeps } = {}): Promise<{ got: boolean; stop: boolean }> {
  const deps = opts.deps ?? {};
  const b = await wechatBinding(ctx.dataRoot);
  if (!b || b.broken) return { got: false, stop: true };
  // 记着的位置是哪一次接入的就只给哪一次用:断开后重新扫码拿到的是新凭据,带着旧位置去问会取不到他的第一句话
  const kept = cursors.get(ctx.dataRoot);
  const from = kept && kept.token === b.token ? kept.cursor : b.cursor;
  let r: Record<string, unknown>;
  try {
    r = await call(b.base, "getupdates", { token: b.token, waitMs: opts.waitMs ?? UPDATES_WAIT_MS, signal: opts.signal, body: { get_updates_buf: from, base_info: INFO } }, deps);
  } catch (e) {
    if (e instanceof WechatError && e.timeout) return { got: false, stop: false };
    throw e;
  }
  const ret = typeof r.ret === "number" ? r.ret : typeof r.errcode === "number" ? r.errcode : 0;
  if (ret === -14) {
    await mutate(ctx.dataRoot, (x) => { x.broken = "微信那边已经断开了，要重新扫码接上。"; }, b.token);
    return { got: false, stop: true };
  }
  if (ret !== 0) throw new WechatError(`取消息被拒（${ret}）`);
  const cursor = typeof r.get_updates_buf === "string" && r.get_updates_buf ? r.get_updates_buf : from;
  cursors.set(ctx.dataRoot, { token: b.token, cursor });
  const now = (deps.now ?? (() => new Date()))();
  let latest = 0, context: string | null = null;
  for (const m of Array.isArray(r.msgs) ? r.msgs : []) {
    if (!isObj(m) || m.from_user_id !== b.user || m.message_type === 2) continue;
    const at = Number(m.create_time_ms);
    const t = Number.isFinite(at) && at > 0 ? Math.min(at, now.getTime()) : now.getTime();
    if (t >= latest) { latest = t; context = str(m.context_token) ?? context; }
  }
  // 重启后会从上次存下的位置重新取到旧消息:只有比记着的「上次说话」更新的才算新的
  if (!latest || (b.last_in_at && latest <= Date.parse(b.last_in_at))) {
    if (cursor !== b.cursor && Array.isArray(r.msgs) && r.msgs.length) await mutate(ctx.dataRoot, (x) => { x.cursor = cursor; }, b.token);
    return { got: false, stop: false };
  }
  const first = !b.last_in_at;
  const reply = await mutate(ctx.dataRoot, (x) => {
    x.cursor = cursor;
    x.last_in_at = new Date(latest).toISOString();
    x.sent = 0;
    if (context) x.context = context;
    const due = !x.replied_at || now.getTime() - Date.parse(x.replied_at) >= REPLY_GAP_MS;
    if (due) x.replied_at = now.toISOString();
    return due;
  }, b.token);
  // null = 这当口已经断开或换了一次接入:这句话不算数
  if (reply === null) return { got: false, stop: false };
  if (reply) {
    const lines = b.off ? [MUTED_OFF] : [first ? FIRST : RENEWED, ...(await digestLines(ctx))];
    await wechatSend(ctx.dataRoot, lines.join("\n"), { hint: false, deps }).catch(() => undefined);
  }
  return { got: true, stop: false };
}

/** 取消息的位置和它属于哪一次接入(按数据目录记;只在取到本人的话时才落到数据里,免得每半分钟写一次) */
const cursors = new Map<string, { token: string; cursor: string }>();
/** 新接上、断开时叫醒后台,不等它下一次来看(双进程形态下页面在另一个进程里,靠后台每几秒看一眼) */
let wake: () => void = () => {};

/** 隔多久看一眼接着没有 */
const CHECK_MS = 5_000;
const BACKOFF_MS = 30_000;
/** 对方没挂住、马上就回了空的:至少隔这么久再问,不空转 */
const IDLE_GAP_MS = 1_500;

/** 后台:接着微信时一直取消息。返回停止函数 */
export function startWechatInbox(ctx: ServiceContext, opts: { deps?: WechatDeps; checkMs?: number; idleGapMs?: number; waitMs?: number; log?: (line: string) => void } = {}): () => void {
  /** 正在取消息的那个循环 */
  let going: AbortController | null = null;
  /** 取消息已经停了的那一次接入(微信那边断开了,要重新扫码):接入没变之前不再起,免得每次来看都白试一回 */
  let parked: string | null = null;
  let closed = false, timer: ReturnType<typeof setTimeout> | undefined, checking = false, again = false;
  const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
    if (signal.aborted) { resolve(); return; }
    const done = () => { clearTimeout(t); signal.removeEventListener("abort", done); resolve(); };
    const t = setTimeout(done, ms); t.unref?.();
    signal.addEventListener("abort", done, { once: true });
  });
  const pump = async (rev: string, stop: AbortController) => {
    let ended = false;
    while (!stop.signal.aborted && !ended) {
      let wait = 0;
      const began = Date.now();
      try {
        const r = await wechatPull(ctx, { signal: stop.signal, deps: opts.deps, ...(opts.waitMs ? { waitMs: opts.waitMs } : {}) });
        if (r.stop) ended = true;
        else if (!r.got) wait = Math.max(0, (opts.idleGapMs ?? IDLE_GAP_MS) - (Date.now() - began));
      } catch { wait = BACKOFF_MS * (0.5 + Math.random()); }
      if (wait && !ended) await sleep(wait, stop.signal);
    }
    // 已经换了一个新的循环(断开后马上重新扫码)时,下面这些都是新循环的,不去动
    if (going !== stop) return;
    going = null;
    cursors.delete(ctx.dataRoot);
    if (ended) parked = rev;
  };
  const check = async () => {
    if (closed) return;
    // 上一次还没看完就又被叫醒:记一笔,完了马上再看一次,不并排跑两条
    if (checking) { again = true; return; }
    checking = true;
    try {
      const b = await wechatBinding(ctx.dataRoot);
      // 重新扫码、被标成断开,这个都会变
      const rev = b ? `${b.bound_at}|${b.broken ? "断开" : ""}` : null;
      if (closed) return;
      if (rev === null) { going?.abort(); going = null; parked = null; cursors.delete(ctx.dataRoot); }
      else if (!going && parked !== rev) { parked = null; going = new AbortController(); void pump(rev, going); }
    } catch (e) { opts.log?.(`[notify-wechat] 没看成微信接着没有:${e instanceof Error ? e.message.slice(0, 120) : String(e)}`); }
    checking = false;
    if (closed) return;
    if (again) { again = false; void check(); return; }
    timer = setTimeout(() => void check(), opts.checkMs ?? CHECK_MS); timer.unref?.();
  };
  wake = () => { if (!closed) { clearTimeout(timer); void check(); } };
  void check();
  return () => { closed = true; clearTimeout(timer); wake = () => {}; going?.abort(); going = null; };
}

registerBackgroundService("notify-wechat", (ctx) => startWechatInbox(ctx, { log: (l) => console.error(l) }));

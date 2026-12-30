/**
 * **定时任务与提醒**(通用机制):到点跑垂类声明的任务 → 结果进本机收件箱 → 按用户设置推送到系统通知、微信或群机器人。
 *
 * Core 只管:什么时候跑(时区 + 时刻 + 当天补跑)、能不能跑(垂类给的「今天开不开门」判定)、
 * 跑出来的消息往哪送(收件箱 / 系统通知 / 微信 / 飞书 · 企业微信 · 钉钉群机器人)、
 * 怎么不吵人(静默时段、同一条 24 小时内不重复推)。
 * **任务做什么、门怎么判**全在垂类(`registerSchedule`),Core 不认识它们。
 * 垂类里随时发生的事(某个条件刚满足)走 `alertNotices`:同样进收件箱、发到接上的渠道,不经过定时那一套。
 *
 * 🔴 只在本程序运行时生效:电脑关机、程序没开就不会跑;当天再打开时,过了时刻还没跑的任务补跑一次。
 *    这句话界面上要原样说给用户 —— 不能让人以为装了就会准点推。
 * 🔴 门判定**取不到**(网络断、上游挂)时**不跑**,并在收件箱说明一次;不当成「开门」去跑。
 *    宁可少推一天,也不在本该休息的日子推一份看着正常的东西。
 * 🔴 群机器人地址本身就是凭据(拿到地址就能往群里发消息):只存本机 `notify/settings.json`(仅当前用户可读),
 *    接口只回显打码后的地址;错误信息里一律去掉地址、key 和签名密钥。
 *
 * 数据经用户数据存储(user_store.ts)存取,默认落在 `<dataRoot>/notify/`:settings.json(设置,含凭据)/ state.json(各任务上次运行)/
 * inbox.json(收件箱,最多 300 条)。「谁在跑」(调度、每一拍、各任务)走 coordination.ts,范围是这个数据目录。
 */
import { execFile } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { UI_PORT } from "./brand.ts";
import { coordination, type Release } from "./coordination.ts";
import { ServiceError, type ServiceContext } from "./service.ts";
import { dateFormat } from "./intl_cache.ts";
import { declareDocKind, UserStoreError, userStore } from "./user_store.ts";
import { wechatBinding, wechatEnable, wechatNote, wechatPoll, wechatRemove, wechatSend, wechatStart, wechatStatusOf } from "./notify_wechat.ts";

/** notify/state.json、notify/inbox.json */
declareDocKind("notify", { dir: "notify" });
/** notify/settings.json:群机器人地址和签名密钥 */
declareDocKind("notify-settings", { dir: "notify", sealed: true });

// ---------------------------------------------------------------- 契约

export interface NotifyContext { type: string; refs: { id: string; date?: string }[] }
export interface NotifyMessage {
  /** Local navigation data, persisted with the inbox item; never included in push text. */
  context?: NotifyContext;
  title: string;
  lines: string[];
  /** 界面内路径(如 `/my-stocks?tab=watch`);推送时前面拼上本机地址 */
  link?: string;
  /** 同一条内容的稳定键:24 小时内同键只推一次(收件箱照写) */
  dedupeKey: string;
}

export interface JobContext {
  ctx: ServiceContext;
  /** 计划时区下的日期 YYYY-MM-DD */
  day: string;
  now: Date;
  signal: AbortSignal;
  /** 这个任务上次留下的状态(由任务自己定义形状,比如已经见过的条目);首次为 undefined */
  state: unknown;
  /** 手动「立即运行」 */
  manual: boolean;
  /** 这个任务设定的运行时刻 HH:MM(用户改过就是改后的) */
  at?: string;
}

export interface JobResult {
  messages: NotifyMessage[];
  /** 要留给下次的状态(不返回 = 保持原样) */
  state?: unknown;
  /** 给界面看的一句话(比如「自选为空,没有可看的」) */
  note?: string;
}

export interface ScheduledJobDef {
  id: string;
  label: string;
  description: string;
  /** 默认时刻 HH:MM(计划时区),用户可改 */
  at: string;
  defaultEnabled: boolean;
  /**
   * true = 不看当天的开门判断(gate),每天到点都跑:任务自己判断有没有活(比如凌晨收拾前一天攒下的事,
   * 凌晨不属于哪一个开门日)。不写 = 跟着开门判断走。
   */
  everyDay?: boolean;
  /** 这个任务一次最多跑多久(毫秒);不写 = 5 分钟。要先等一段前置工作再接着做的任务才放宽 */
  timeoutMs?: number;
  run(job: JobContext): Promise<JobResult>;
}

export type GateResult =
  | { status: "open"; reason?: string }
  | { status: "closed"; reason: string }
  | { status: "unavailable"; reason: string };

export interface ScheduleDef {
  /** IANA 时区名,所有时刻按它算 */
  timeZone: string;
  /** 界面上解释「哪些天会跑」的一句话 */
  gateNote: string;
  /** 今天开不开门。必须自己处理超时 / 取消;拿不准就返回 unavailable,不要猜 */
  gate(g: { ctx: ServiceContext; day: string; now: Date; signal: AbortSignal }): Promise<GateResult>;
  jobs: readonly ScheduledJobDef[];
  /**
   * 每一拍(约每分钟)都调一次的钩子,给「一天在几个固定时点各做一次」的事用(比如盘中快照)。
   * 在调度占位里运行、有超时;这一拍要不要干活由它自己判断,不干活时别联网。
   * `gate()` 是同一份当日开门判断(按天缓存),要用时再调。返回的一句话和出错都只进本拍报告,不影响定时任务。
   */
  beat?(b: { ctx: ServiceContext; day: string; hm: string; now: Date; signal: AbortSignal; gate: () => Promise<GateResult> }): Promise<string | void>;
}

const JOB_ID = /^[a-z][a-z0-9_]{0,39}$/;
const HM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

let registered: ScheduleDef | null = null;

/** 垂类入口注册一次;Core 不 import 垂类(与 deep_target_registry 同一个注册槽写法) */
export function registerSchedule(def: ScheduleDef): void {
  if (registered && registered !== def) throw new Error("定时任务已经注册");
  validateSchedule(def);
  registered = def;
}

export function currentSchedule(): ScheduleDef | null {
  return registered;
}

export function validateSchedule(def: ScheduleDef): void {
  try { new Intl.DateTimeFormat("en-US", { timeZone: def.timeZone }); } catch { throw new Error(`定时任务的时区不认识:${def.timeZone}`); }
  if (typeof def.gate !== "function") throw new Error("定时任务缺少 gate 判定");
  if (def.beat !== undefined && typeof def.beat !== "function") throw new Error("定时任务的每拍钩子不是函数");
  const seen = new Set<string>();
  for (const j of def.jobs) {
    if (!JOB_ID.test(j.id)) throw new Error(`定时任务 id 不合法:${j.id}`);
    if (seen.has(j.id)) throw new Error(`定时任务 id 重复:${j.id}`);
    seen.add(j.id);
    if (!HM.test(j.at)) throw new Error(`定时任务 ${j.id} 的时刻不是 HH:MM:${j.at}`);
    if (typeof j.run !== "function") throw new Error(`定时任务 ${j.id} 缺少 run`);
  }
}

// ---------------------------------------------------------------- 存储

/** 能接的群机器人;再加上微信(notify_wechat.ts)和这台电脑的系统通知 */
export type WebhookKind = "feishu" | "wecom" | "dingtalk";

interface Webhook { id: string; kind: WebhookKind; url: string; secret?: string; label: string; enabled: boolean }

interface Settings {
  version: 1;
  system: boolean;
  quiet: { enabled: boolean; from: string; to: string };
  webhooks: Webhook[];
  jobs: Record<string, { enabled?: boolean; at?: string }>;
}

interface JobState {
  last_day?: string;
  last_run_at?: string;
  status?: "ok" | "failed" | "blocked" | "skipped" | "running";
  note?: string;
  attempt?: { day: string; n: number; retry_after?: string };
  data?: unknown;
}

interface State {
  version: 1;
  gate?: { day: string; status: GateResult["status"]; reason?: string; checked_at: string };
  gate_notice_day?: string;
  jobs: Record<string, JobState>;
  /** dedupeKey → 最近一次成功推送时间 */
  sent: Record<string, string>;
  /** 群机器人 id → 上次发到、上次没发到(页面在每个渠道旁边如实写) */
  channels?: Record<string, ChannelMark>;
}
interface ChannelMark { ok_at?: string; error?: string; error_at?: string }

export interface InboxItem { context?: NotifyContext; id: string; at: string; job: string; job_label: string; title: string; lines: string[]; link?: string; read: boolean; kind: "message" | "notice" }

const INBOX_MAX = 300;
const DEFAULT_SETTINGS: Settings = {
  version: 1, system: false, quiet: { enabled: false, from: "22:00", to: "08:00" }, webhooks: [], jobs: {},
};

/**
 * notify 目录下的本机文件路径。目录与文件**逐级拒绝符号链接**:不能借一条链接把设置 / 收件箱读写到数据目录以外
 * (Codex 审计 2026-10-09 A2)。读写设置、状态、收件箱前也先过一遍这道检查。
 */
function notifyPath(dataRoot: string, name: string): string {
  const base = fs.existsSync(dataRoot) ? fs.realpathSync(dataRoot) : path.resolve(dataRoot);
  const dir = path.join(base, "notify");
  for (const p of [dir, path.join(dir, name)]) {
    let st: fs.Stats | null = null;
    try { st = fs.lstatSync(p); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
    if (st?.isSymbolicLink()) throw new ServiceError("notify_path_symlink", "通知目录里有符号链接，已拒绝读写（不能借链接读写数据目录以外的文件）");
  }
  return path.join(dir, name);
}

type NotifyDoc = "settings" | "state" | "inbox";
const docOf = (dataRoot: string, name: NotifyDoc): [kind: string, id: string] => {
  notifyPath(dataRoot, `${name}.json`);
  return [name === "settings" ? "notify-settings" : "notify", name];
};
const toText = (v: unknown) => JSON.stringify(v, null, 2) + "\n";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 通知文件读坏了:报错,**不能**当成默认值 —— 之后任何一次保存都会用默认值把原文件覆盖掉(A4) */
const corrupt = (name: string): never => {
  throw new ServiceError("notify_file_corrupt", `通知的 ${name}.json 读不出来（内容损坏或不是普通文件），为免覆盖原文件已停止读写；请修复或删除数据目录里的 notify/${name}.json 后重试`);
};

/** 存储读不出(不是普通文件、没权限等)按损坏处理;业务错误和存储自己的错误照原样抛 */
const ioCorrupt = (name: NotifyDoc) => (e: unknown): never => {
  if (e instanceof ServiceError || e instanceof UserStoreError || !(e instanceof Error && "syscall" in e)) throw e;
  return corrupt(name);
};

/** 解析 notify 下的 JSON。不存在 = null;解析不了 → 报错 */
function parseNotify(name: NotifyDoc, body: string | null): unknown {
  if (body === null) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(body); } catch { return corrupt(name); }
  // 文件里写着 null 不等于「没有文件」:当成没有,下一次保存就用默认值把它覆盖了(审计第二轮 A4)
  return parsed === null ? corrupt(name) : parsed;
}

async function readNotify(dataRoot: string, name: NotifyDoc): Promise<unknown> {
  const [kind, id] = docOf(dataRoot, name);
  const doc = await userStore(dataRoot).docs.get(kind, id).catch(ioCorrupt(name));
  return parseNotify(name, doc?.body ?? null);
}

/** 原子的读-改-写:`fn` 同步,拿到解析后的内容(没有是 null),返回要写回的值(undefined = 不改) */
function updateNotify<T>(dataRoot: string, name: NotifyDoc, fn: (raw: unknown) => { value?: unknown; result: T }): Promise<T> {
  const [kind, id] = docOf(dataRoot, name);
  return userStore(dataRoot).docs.update(kind, id, (cur) => {
    const { value, result } = fn(parseNotify(name, cur));
    return { ...(value === undefined ? {} : { body: toText(value) }), result };
  }).catch(ioCorrupt(name));
}

/** 设置没有文件 = 默认值;内容坏了**报错**(原文件里可能还有能救回来的机器人地址,不能让下一次保存覆盖掉) */
function parseSettings(raw: unknown): Settings {
  if (raw === null) return structuredClone(DEFAULT_SETTINGS);
  if (!isObj(raw)) return corrupt("settings");
  const quiet = isObj(raw.quiet) ? raw.quiet : {};
  // 🔴 机器人记录坏了(字段缺 / 类型错 / 地址不合规)也按文件损坏处理:以前悄悄滤掉,
  //    下一次随便改个开关就把这条连同它的地址从磁盘上删了(审计第二轮 A4)
  const hooks = raw.webhooks === undefined ? [] : Array.isArray(raw.webhooks) ? raw.webhooks : corrupt("settings");
  return {
    version: 1,
    system: raw.system === true,
    quiet: {
      enabled: quiet.enabled === true,
      from: typeof quiet.from === "string" && HM.test(quiet.from) ? quiet.from : DEFAULT_SETTINGS.quiet.from,
      to: typeof quiet.to === "string" && HM.test(quiet.to) ? quiet.to : DEFAULT_SETTINGS.quiet.to,
    },
    webhooks: hooks.map((h): Webhook => {
      if (!isObj(h) || typeof h.id !== "string" || typeof h.url !== "string" || !isKind(h.kind)) return corrupt("settings");
      if (checkWebhookUrl(h.kind, h.url) === null) return corrupt("settings");
      return { id: h.id, kind: h.kind, url: h.url, ...(typeof h.secret === "string" && h.secret ? { secret: h.secret } : {}),
        label: typeof h.label === "string" ? h.label.slice(0, 40) : "", enabled: h.enabled !== false };
    }),
    jobs: isObj(raw.jobs) ? Object.fromEntries(Object.entries(raw.jobs).flatMap(([k, v]) => (JOB_ID.test(k) && isObj(v)
      ? [[k, { ...(typeof v.enabled === "boolean" ? { enabled: v.enabled } : {}), ...(typeof v.at === "string" && HM.test(v.at) ? { at: v.at } : {}) }]]
      : []))) : {},
  };
}

export async function loadSettings(dataRoot: string): Promise<Settings> {
  return parseSettings(await readNotify(dataRoot, "settings"));
}

/** 改设置:读出、改、写回在同一次原子操作里;`fn` 里报错就不写 */
function mutateSettings(dataRoot: string, fn: (s: Settings) => void): Promise<void> {
  return updateNotify(dataRoot, "settings", (raw) => { const s = parseSettings(raw); fn(s); return { value: s, result: undefined }; });
}

/** 运行状态只是去重和「上次发到没有」的记账:坏了按空状态重来(最多重推一次),不挡住调度。符号链接照样拒绝 */
function parseState(raw: unknown): State {
  const strMap = (v: unknown): Record<string, string> => (isObj(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === "string")) as Record<string, string> : {});
  if (!isObj(raw)) return { version: 1, jobs: {}, sent: {} };
  const gate = isObj(raw.gate) && typeof raw.gate.day === "string" && typeof raw.gate.checked_at === "string"
    && ["open", "closed", "unavailable"].includes(String(raw.gate.status)) ? raw.gate as State["gate"] : undefined;
  return {
    version: 1,
    ...(gate ? { gate } : {}),
    ...(typeof raw.gate_notice_day === "string" ? { gate_notice_day: raw.gate_notice_day } : {}),
    jobs: isObj(raw.jobs) ? Object.fromEntries(Object.entries(raw.jobs).filter(([, v]) => isObj(v))) as Record<string, JobState> : {},
    sent: strMap(raw.sent),
    ...(isObj(raw.channels) ? { channels: Object.fromEntries(Object.entries(raw.channels).filter(([, v]) => isObj(v)).map(([k, v]) => [k, strMap(v) as ChannelMark])) } : {}),
  };
}
const corruptAsEmpty = (e: unknown): null => { if (e instanceof ServiceError && e.code === "notify_file_corrupt") return null; throw e; };

async function loadState(dataRoot: string): Promise<State> {
  return parseState(await readNotify(dataRoot, "state").catch(corruptAsEmpty));
}

function parseInbox(raw: unknown): InboxItem[] {
  if (raw === null) return [];
  const items = isObj(raw) && Array.isArray(raw.items) ? raw.items : corrupt("inbox");
  // 某一条结构坏了(比如 lines 被写成字符串,正文其实还在)也按损坏报错,不悄悄滤掉 ——
  // 滤掉之后「全部标已读」一写回,这条就永久没了(审计第二轮 A4)
  if (!items.every((x) => isObj(x) && typeof x.id === "string" && typeof x.title === "string" && Array.isArray(x.lines))) return corrupt("inbox");
  return items as InboxItem[];
}

async function loadInbox(dataRoot: string): Promise<InboxItem[]> {
  return parseInbox(await readNotify(dataRoot, "inbox"));
}

/** Exact local snapshot lookup, including items outside the overview page. */
export async function notifyInboxItem(dataRoot: string, id: string): Promise<InboxItem | null> {
  return (await loadInbox(dataRoot)).find(item => item.id === id) ?? null;
}

/**
 * 状态的读改写:双进程形态下定时任务和本机 API 在两个进程里,由存储的原子读-改-写保证互不覆盖。
 * 状态读坏了按空状态重来。
 */
function mutateState<T = void>(dataRoot: string, fn: (s: State) => T): Promise<T> {
  const [kind, id] = docOf(dataRoot, "state");
  return userStore(dataRoot).docs.update(kind, id, (cur) => {
    let raw: unknown = null;
    try { raw = parseNotify("state", cur); } catch (e) { corruptAsEmpty(e); }
    const s = parseState(raw);
    const result = fn(s);
    return { body: toText(s), result };
  }).catch(ioCorrupt("state"));
}

/** 收件箱的读改写;`fn` 返回 undefined = 不改 */
function mutateInbox(dataRoot: string, fn: (items: InboxItem[]) => InboxItem[] | undefined): Promise<void> {
  return updateNotify(dataRoot, "inbox", (raw) => {
    const items = fn(parseInbox(raw));
    return { ...(items === undefined ? {} : { value: { version: 1, items: items.slice(0, INBOX_MAX) } }), result: undefined };
  });
}

function addInbox(dataRoot: string, items: InboxItem[]): Promise<void> {
  if (!items.length) return Promise.resolve();
  return mutateInbox(dataRoot, (all) => [...items, ...all]);
}

/** 一条要放进收件箱的消息(编号由调用方给,同一个编号只放一次) */
export type NoticeItem = Omit<InboxItem, "read" | "kind" | "at">;

/** 放进收件箱,已经在的不重复放;返回这次新放进去的那几条 */
function addFresh(dataRoot: string, items: NoticeItem[], now: Date): Promise<NoticeItem[]> {
  if (!items.length) return Promise.resolve([]);
  return updateNotify(dataRoot, "inbox", (raw) => {
    const all = parseInbox(raw);
    const have = new Set(all.map((x) => x.id));
    const fresh = items.filter((x, i) => !have.has(x.id) && items.findIndex((y) => y.id === x.id) === i);
    if (!fresh.length) return { result: fresh };
    const add = fresh.map((x): InboxItem => ({ ...x, read: false, kind: "message", at: now.toISOString() }));
    return { value: { version: 1, items: [...add, ...all].slice(0, INBOX_MAX) }, result: fresh };
  });
}

const newId = () => crypto.randomBytes(6).toString("hex");

// ---------------------------------------------------------------- 时钟

/** 计划时区下的日期与时刻(不信任本机时区设置) */
export function localClock(now: Date, timeZone: string): { day: string; hm: string } {
  const parts = Object.fromEntries(dateFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map((p) => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hm: `${parts.hour}:${parts.minute}` };
}

/** 静默时段:from > to 表示跨午夜(22:00–08:00) */
export function inQuietHours(q: Settings["quiet"], hm: string): boolean {
  if (!q.enabled || q.from === q.to) return false;
  return q.from < q.to ? hm >= q.from && hm < q.to : hm >= q.from || hm < q.to;
}

// ---------------------------------------------------------------- 推送渠道

const WEBHOOK_RULES: Record<WebhookKind, { label: string; hosts: string[]; path: RegExp; query?: string }> = {
  feishu: { label: "飞书", hosts: ["open.feishu.cn", "open.larksuite.com"], path: /^\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9-]{8,80}$/ },
  wecom: { label: "企业微信", hosts: ["qyapi.weixin.qq.com"], path: /^\/cgi-bin\/webhook\/send$/, query: "key" },
  dingtalk: { label: "钉钉", hosts: ["oapi.dingtalk.com"], path: /^\/robot\/send$/, query: "access_token" },
};

const KINDS: readonly WebhookKind[] = ["feishu", "wecom", "dingtalk"];
const isKind = (v: unknown): v is WebhookKind => KINDS.includes(v as WebhookKind);

/** 粘贴进来的地址是哪一家的(页面只让用户贴地址,不用先选);三家都不是返回 null */
export function webhookKindOf(raw: string): WebhookKind | null {
  return KINDS.find((k) => checkWebhookUrl(k, raw) !== null) ?? null;
}

/**
 * 只接受三家官方机器人地址(https + 固定域名 + 固定路径)。
 * 🔴 这是**白名单**,不是「不是内网就行」:任意地址都能填的话,这个功能就成了让本机替人往任意网址发请求的口子。
 */
export function checkWebhookUrl(kind: WebhookKind, raw: string): string | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  const rule = WEBHOOK_RULES[kind];
  if (u.protocol !== "https:" || u.username || u.password || u.port || !rule.hosts.includes(u.hostname) || !rule.path.test(u.pathname)) return null;
  if (rule.query && !/^[A-Za-z0-9_-]{8,128}$/.test(u.searchParams.get(rule.query) ?? "")) return null;
  if (kind === "feishu" && u.search) return null;
  return u.toString();
}

/** 打码:只露域名和末尾 4 位,够用户认出是哪一个 */
export function maskWebhookUrl(url: string): string {
  try {
    const u = new URL(url);
    const tail = (u.searchParams.get("key") ?? u.searchParams.get("access_token") ?? u.pathname.split("/").pop() ?? "").slice(-4);
    return `${u.hostname}/…${tail}`;
  } catch { return "…"; }
}

/** 错误文字里去掉地址、key、签名密钥 —— 平台回包、网络错误都可能把它们带出来 */
export function scrubSecrets(text: string, hook?: Pick<Webhook, "url" | "secret">): string {
  let out = String(text);
  const secrets: string[] = [];
  if (hook) {
    secrets.push(hook.url);
    try {
      const u = new URL(hook.url);
      for (const v of u.searchParams.values()) secrets.push(v);
      secrets.push(u.pathname.split("/").pop() ?? "");
    } catch { /* 已校验过的地址不会走到这里 */ }
    if (hook.secret) secrets.push(hook.secret);
  }
  for (const s of secrets.filter((x) => x.length >= 6).sort((a, b) => b.length - a.length)) out = out.split(s).join("***");
  return out.replace(/https?:\/\/\S+/gi, "<地址>").slice(0, 200);
}

/** 飞书:以 `timestamp\nsecret` 为 HMAC-SHA256 密钥、对空串签名,base64;timestamp 单位秒,放进请求体 */
export function feishuSign(secret: string, tsSec: number): string {
  return crypto.createHmac("sha256", `${tsSec}\n${secret}`).update("").digest("base64");
}

/** 钉钉:以 secret 为密钥、对 `timestamp\nsecret` 签名,base64 后再 URL 编码;timestamp 单位毫秒,拼在地址上 */
export function dingtalkSign(secret: string, tsMs: number): string {
  return encodeURIComponent(crypto.createHmac("sha256", secret).update(`${tsMs}\n${secret}`).digest("base64"));
}

/** 企业微信文本消息上限 2048 字节,三家取最小的那个;中文 3 字节一个,按字节截 */
const TEXT_MAX_BYTES = 2000;
function clipBytes(text: string, max = TEXT_MAX_BYTES): string {
  if (Buffer.byteLength(text, "utf8") <= max) return text;
  const tail = "\n…(完整内容见收件箱)";
  let out = "";
  for (const ch of text) {
    if (Buffer.byteLength(out + ch + tail, "utf8") > max) break;
    out += ch;
  }
  return out + tail;
}

export function messageText(m: Pick<NotifyMessage, "title" | "lines" | "link">, base = uiBase()): string {
  const local = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(base);
  const link = m.link ? `\n${local ? "在本机打开" : "打开"}:${base}${m.link}` : "";
  return clipBytes(`【${m.title}】\n${m.lines.join("\n")}${link}`);
}

/**
 * 推送里的链接:本机模式只在这台电脑上能打开;远程模式用对外地址(启动器经 VRA_PUSH_LINK_BASE 传给 API)。
 * 本机页面端口默认见 brand.ts;被占用时启动器换了端口,经 VRA_UI_PORT 告诉 API。
 */
export function uiBase(env: NodeJS.ProcessEnv = process.env): string {
  const port = /^\d{1,5}$/.test(env.VRA_UI_PORT ?? "") ? env.VRA_UI_PORT : String(UI_PORT);
  return (env.VRA_PUSH_LINK_BASE || env.VRA_PUBLIC_URL || `http://127.0.0.1:${port}`).replace(/\/+$/, "");
}

export interface Deps {
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  system?: (title: string, body: string) => Promise<void>;
  platform?: NodeJS.Platform;
}

class PushError extends Error {
  readonly retry: boolean;
  constructor(message: string, retry: boolean) { super(message); this.retry = retry; }
}

export function webhookRequest(hook: Webhook, text: string, now: Date): { url: string; body: Record<string, unknown> } {
  if (hook.kind === "feishu") {
    const ts = Math.floor(now.getTime() / 1000);
    return { url: hook.url, body: { ...(hook.secret ? { timestamp: String(ts), sign: feishuSign(hook.secret, ts) } : {}), msg_type: "text", content: { text } } };
  }
  if (hook.kind === "dingtalk") {
    const ts = now.getTime();
    return { url: hook.secret ? `${hook.url}&timestamp=${ts}&sign=${dingtalkSign(hook.secret, ts)}` : hook.url, body: { msgtype: "text", text: { content: text } } };
  }
  return { url: hook.url, body: { msgtype: "text", text: { content: text } } };
}

async function postWebhook(hook: Webhook, text: string, deps: Deps): Promise<void> {
  const doFetch = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let last: PushError | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(attempt === 1 ? 1000 : 3000);
    // 每次重试重新签名:签名带时间戳,平台只认一小时内的
    const { url, body } = webhookRequest(hook, text, new Date());
    try {
      const res = await doFetch(url, {
        method: "POST", headers: { "Content-Type": "application/json; charset=utf-8" }, body: JSON.stringify(body),
        redirect: "error", signal: AbortSignal.timeout(10_000),
      });
      const raw = await res.text();
      if (res.status === 429 || res.status >= 500) { last = new PushError(`平台暂时不可用(HTTP ${res.status})`, true); continue; }
      if (!res.ok) throw new PushError(`平台拒绝(HTTP ${res.status})`, false);
      let j: Record<string, unknown> = {};
      try { j = JSON.parse(raw) as Record<string, unknown>; } catch { throw new PushError("平台返回的不是 JSON", false); }
      const code = hook.kind === "feishu" ? (j.code ?? j.StatusCode) : j.errcode;
      if (code === 0) return;
      const msg = String(j.msg ?? j.errmsg ?? j.StatusMessage ?? "");
      throw new PushError(`平台返回错误 ${String(code)}${msg ? `:${msg}` : ""}`, false);
    } catch (e) {
      if (e instanceof PushError && !e.retry) throw new PushError(scrubSecrets(e.message, hook), false);
      last = new PushError(scrubSecrets(e instanceof Error ? e.message : String(e), hook), true);
    }
  }
  throw last ?? new PushError("发送失败", false);
}

export function systemSupported(platform: NodeJS.Platform = process.platform): boolean {
  return platform === "darwin" || platform === "linux";
}
const SYSTEM_UNSUPPORTED = "系统通知目前只支持 macOS 和 Linux;Windows 可以接到微信、飞书、企业微信或钉钉";

/**
 * 系统通知。参数**按 argv 传**,不拼进脚本字符串 —— 消息里有引号、反斜杠也不会变成脚本。
 * ⚠️ Windows 暂不支持(没有不装第三方模块就稳定可用的写法),界面上会说明并建议接到微信或群机器人。
 */
function systemNotify(title: string, body: string, platform: NodeJS.Platform): Promise<void> {
  const run = (cmd: string, args: string[]) => new Promise<void>((resolve, reject) => {
    execFile(cmd, args, { timeout: 10_000, windowsHide: true }, (err) => (err ? reject(new PushError(`系统通知没发出去(${(err as NodeJS.ErrnoException).code ?? "失败"})`, false)) : resolve()));
  });
  if (platform === "darwin") {
    return run("osascript", ["-e", "on run argv", "-e", "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run", title, body]);
  }
  if (platform === "linux") return run("notify-send", ["--", title, body]);
  return Promise.reject(new PushError(SYSTEM_UNSUPPORTED, false));
}

interface PushOutcome { channel: string; ok: boolean; error?: string; hook?: string }

/** 系统通知和各个群机器人同时发:一个不通(连重试最长等三十多秒)不拖住别的。结果的先后和设置里的先后一致 */
async function pushAll(settings: Settings, m: NotifyMessage, deps: Deps): Promise<PushOutcome[]> {
  const sends: Promise<PushOutcome>[] = [];
  if (settings.system) {
    const body = clipBytes(m.lines.slice(0, 3).join(" · "), 240);
    sends.push((async (): Promise<PushOutcome> => {
      try {
        await (deps.system ?? ((t, b) => systemNotify(t, b, deps.platform ?? process.platform)))(m.title, body);
        return { channel: "系统通知", ok: true };
      } catch (e) { return { channel: "系统通知", ok: false, error: e instanceof Error ? e.message : String(e) }; }
    })());
  }
  for (const h of settings.webhooks.filter((x) => x.enabled)) {
    const name = h.label || WEBHOOK_RULES[h.kind].label;
    sends.push(postWebhook(h, messageText(m), deps).then(
      (): PushOutcome => ({ channel: name, ok: true, hook: h.id }),
      (e: unknown): PushOutcome => ({ channel: name, ok: false, error: scrubSecrets(e instanceof Error ? e.message : String(e), h), hook: h.id })));
  }
  return Promise.all(sends);
}

/** 现在接着的去处:设置里的(系统通知、群机器人),和微信(接着、没停) */
async function outbound(ctx: ServiceContext): Promise<{ settings: Settings; wechat: boolean; any: boolean }> {
  const settings = await loadSettings(ctx.dataRoot);
  const bound = await wechatBinding(ctx.dataRoot);
  const wechat = bound !== null && !bound.off;
  return { settings, wechat, any: wechat || settings.system || settings.webhooks.some((h) => h.enabled) };
}

/** 发到所有接上的去处,并记下每个群机器人这一次发到没有(微信的记在它自己的数据里) */
async function pushEverywhere(ctx: ServiceContext, to: { settings: Settings; wechat: boolean }, m: NotifyMessage, deps: Deps, now: Date): Promise<PushOutcome[]> {
  const [outs, r] = await Promise.all([
    pushAll(to.settings, m, deps),
    to.wechat ? wechatSend(ctx.dataRoot, messageText(m), { deps: { ...(deps.fetch ? { fetch: deps.fetch } : {}), now: () => now } }) : null,
  ]);
  // 没接(刚断开)不算一次失败
  if (r?.ok) outs.push({ channel: "微信", ok: true });
  else if (r && r.code !== "none") outs.push({ channel: "微信", ok: false, error: r.error });
  const hooks = outs.filter((o) => o.hook);
  if (hooks.length) {
    await mutateState(ctx.dataRoot, (s) => {
      const marks = (s.channels ??= {});
      for (const o of hooks) {
        const was = marks[o.hook!];
        marks[o.hook!] = o.ok ? { ok_at: now.toISOString() } : { ...(was?.ok_at ? { ok_at: was.ok_at } : {}), error: o.error ?? "没发出去", error_at: now.toISOString() };
      }
    });
  }
  return outs;
}

// ---------------------------------------------------------------- 往外发的队列

/**
 * 随时发生的提醒往外发(微信、群机器人、系统通知)在后台排队:调用方只等收件箱写完,不等网络 ——
 * 按节拍核对的循环不能被一个不通的去处拖住。
 * - 一批一批来(同一批里几个去处同时发);
 * - 积压有上限:最多排 OUT_MAX 批,再多就放下最早的那一批;
 * - 排了太久的不再发(过了时的提醒发过去只会误导);
 * - 放下的、不再发的,都在接着的去处上记一笔原因,页面上看得到(收件箱里那一条还在);
 * - 进程正常退出前限时等它发完(outboundSettled)。进程被强行结束时,还排着的那些只留在收件箱里。
 */
interface OutJob { ctx: ServiceContext; queued: number; run: () => Promise<void> }
const OUT_MAX = 20;
const OUT_WAIT_MS = 10 * 60_000;
const UNSENT_CROWDED = "排着队的提醒太多，有一条没有发过来（站内消息里有）。";
const UNSENT_LATE = "等了太久没发出去，有一条不再发了（站内消息里有）。";
const outQueue: OutJob[] = [];
let outBusy = false;
const outWaiters: (() => void)[] = [];

/** 在接着的每个去处上记一笔「有一条没发过来」 */
async function markUnsent(ctx: ServiceContext, reason: string): Promise<void> {
  const now = new Date();
  const to = await outbound(ctx);
  const hooks = to.settings.webhooks.filter((h) => h.enabled);
  if (hooks.length) {
    await mutateState(ctx.dataRoot, (s) => {
      const marks = (s.channels ??= {});
      for (const h of hooks) { const was = marks[h.id]; marks[h.id] = { ...(was?.ok_at ? { ok_at: was.ok_at } : {}), error: reason, error_at: now.toISOString() }; }
    });
  }
  if (to.wechat) await wechatNote(ctx.dataRoot, reason, now);
}

function drainOutbound(): void {
  if (outBusy) return;
  const job = outQueue.shift();
  if (!job) { for (const done of outWaiters.splice(0)) done(); return; }
  outBusy = true;
  const late = performance.now() - job.queued > OUT_WAIT_MS;
  void Promise.resolve().then(() => (late ? markUnsent(job.ctx, UNSENT_LATE) : job.run()))
    .catch((e) => console.error(`[notify] 提醒没发出去:${scrubSecrets(e instanceof Error ? e.message : String(e))}`))
    .finally(() => { outBusy = false; drainOutbound(); });
}

function enqueueOutbound(ctx: ServiceContext, run: () => Promise<void>): void {
  if (outQueue.length >= OUT_MAX) void markUnsent(outQueue.shift()!.ctx, UNSENT_CROWDED).catch(() => undefined);
  outQueue.push({ ctx, queued: performance.now(), run });
  drainOutbound();
}

/**
 * 排着队的外发都发完了。给了时限就最多等这么久 —— 进程正常退出前用:刚触发的提醒别只进了收件箱。
 */
export function outboundSettled(timeoutMs?: number): Promise<void> {
  if (!outBusy && !outQueue.length) return Promise.resolve();
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const done = () => { clearTimeout(timer); resolve(); };
    outWaiters.push(done);
    if (timeoutMs !== undefined) { timer = setTimeout(done, timeoutMs); timer.unref(); }
  });
}

// ---------------------------------------------------------------- 随时发生的提醒

async function sendAlerts(ctx: ServiceContext, items: NoticeItem[], now: Date, deps: Deps): Promise<void> {
  const to = await outbound(ctx);
  if (!to.any) return;
  const tz = currentSchedule()?.timeZone;
  if (inQuietHours(to.settings.quiet, tz ? localClock(now, tz).hm : now.toISOString().slice(11, 16))) return;
  for (const x of items) {
    await pushEverywhere(ctx, to, { title: `${x.job_label} · ${x.title}`, lines: x.lines, ...(x.link ? { link: x.link } : {}), dedupeKey: x.id }, deps, now);
  }
}

/**
 * 随时发生的提醒:放进收件箱;这次新放进去的那几条,再发到接上的去处(微信、群机器人、系统通知)。
 * - 同一个编号只放一次、只发一次:调用方中途断了再来一遍,不会重发;
 * - 收件箱写完才返回;往外发在后台排队,不让调用方等(调用方多半在按节拍核对的循环里);
 * - 静默时段只进收件箱。往外发没成不重试(收件箱里有),原因记在那个去处上。
 * 返回这次新放进收件箱的条数。
 */
export async function alertNotices(ctx: ServiceContext, items: NoticeItem[], opts: { now?: Date; deps?: Deps } = {}): Promise<number> {
  const now = opts.now ?? new Date();
  const fresh = await addFresh(ctx.dataRoot, items, now);
  if (fresh.length) {
    // 什么都没接就不排队;这一眼没看成就照常排上,到发的时候再看
    const to = await outbound(ctx).catch(() => null);
    if (!to || to.any) enqueueOutbound(ctx, () => sendAlerts(ctx, fresh, now, opts.deps ?? {}));
  }
  return fresh.length;
}

// ---------------------------------------------------------------- 运行

const JOB_TIMEOUT_MS = 5 * 60_000;
const GATE_TIMEOUT_MS = 90_000;
const GATE_RETRY_MS = 15 * 60_000;
const BEAT_TIMEOUT_MS = 60_000;
const RETRY_AFTER_MS = 10 * 60_000;
const MAX_ATTEMPTS = 3;
const DEDUPE_MS = 24 * 3600_000;

const running = new Set<string>();
const ticking = new Set<string>();

function withTimeout<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>, what: string): Promise<T> {
  const ac = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    fn(ac.signal),
    new Promise<never>((_, reject) => { timer = setTimeout(() => { ac.abort(); reject(new Error(`${what}超时(${Math.round(ms / 1000)} 秒)`)); }, ms); }),
  ]).finally(() => clearTimeout(timer));
}

function checkResult(r: unknown): JobResult {
  if (!isObj(r) || !Array.isArray(r.messages)) throw new Error("任务没有返回消息列表");
  for (const m of r.messages) {
    if (!isObj(m) || typeof m.title !== "string" || !m.title.trim() || !Array.isArray(m.lines) || m.lines.some((l) => typeof l !== "string")
      || typeof m.dedupeKey !== "string" || !m.dedupeKey || (m.link !== undefined && (typeof m.link !== "string" || !m.link.startsWith("/")))) {
      throw new Error("任务返回的消息格式不对");
    }
  }
  for (const m of r.messages) {
    if (m.context !== undefined && (!isObj(m.context) || typeof m.context.type !== "string" || !Array.isArray(m.context.refs)
      || !m.context.refs.every((ref: unknown) => isObj(ref) && typeof ref.id === "string" && (ref.date === undefined || typeof ref.date === "string")))) {
      throw new Error("任务返回的本地导航数据格式不对");
    }
  }
  return r as unknown as JobResult;
}

const jobAt = (s: Settings, j: ScheduledJobDef) => s.jobs[j.id]?.at ?? j.at;
const jobEnabled = (s: Settings, j: ScheduledJobDef) => s.jobs[j.id]?.enabled ?? j.defaultEnabled;

/** 投递:收件箱必写;推送按静默 / 去重过滤(手动运行不过滤,也不记推送时间 —— 否则当天定时那次会被去重吞掉) */
async function deliver(ctx: ServiceContext, job: ScheduledJobDef, messages: NotifyMessage[], now: Date, hm: string, manual: boolean, deps: Deps): Promise<string> {
  if (!messages.length) return "";
  const deliveries = messages.map(m => {
    const id = newId();
    const link = m.context && m.link ? (() => { const url = new URL(m.link, "http://local"); url.searchParams.set("message", id); return `${url.pathname}${url.search}${url.hash}`; })() : m.link;
    return { id, message: { ...m, ...(link ? { link } : {}) } };
  });
  await addInbox(ctx.dataRoot, deliveries.map(({ id, message: m }) => ({
    id, at: now.toISOString(), job: job.id, job_label: job.label, title: m.title, lines: m.lines, ...(m.link ? { link: m.link } : {}), ...(m.context ? { context: m.context } : {}), read: false, kind: "message" as const,
  })));
  const to = await outbound(ctx);
  if (!to.any) return "已放进收件箱(没开推送)";
  if (!manual && inQuietHours(to.settings.quiet, hm)) return "已放进收件箱(静默时段不推送)";
  const state = await loadState(ctx.dataRoot);
  const notes: string[] = [];
  const sentKeys: string[] = [];
  for (const { message: m } of deliveries) {
    if (!manual) {
      const last = Date.parse(state.sent[m.dedupeKey] ?? "");
      if (Number.isFinite(last) && now.getTime() - last < DEDUPE_MS) { notes.push(`「${m.title}」24 小时内推过,这次不重复推`); continue; }
    }
    const outs = await pushEverywhere(ctx, to, m, deps, now);
    const ok = outs.filter((o) => o.ok).map((o) => o.channel);
    const bad = outs.filter((o) => !o.ok).map((o) => `${o.channel}:${o.error}`);
    if (ok.length) sentKeys.push(m.dedupeKey);
    notes.push([ok.length ? `已推送到 ${ok.join("、")}` : "", bad.length ? `没推出去 —— ${bad.join(";")}` : ""].filter(Boolean).join(";"));
  }
  if (sentKeys.length && !manual) {
    await mutateState(ctx.dataRoot, (s) => {
      for (const k of sentKeys) s.sent[k] = now.toISOString();
      for (const [k, t] of Object.entries(s.sent)) if (now.getTime() - Date.parse(t) > 2 * DEDUPE_MS) delete s.sent[k];
    });
  }
  return [...new Set(notes.filter(Boolean))].join(";");
}

/** 本数据目录的占位:先拒绝 notify 目录是符号链接的情况(默认实现的占位文件落在这个目录里) */
function notifyCoord(dataRoot: string) {
  notifyPath(dataRoot, "coord");
  return coordination(dataRoot);
}
/** 某个任务「正在运行」的跨进程占位:持有者进程活着才算(进程没了会释放,不会一直显示运行中) */
const jobHold = (id: string) => `notify/job/${id.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^[^A-Za-z0-9]/, "x")}`;
/** 调度器在跑的跨进程占位(双进程形态下页面所在的 API 进程据此显示「定时任务在运行」) */
const SCHEDULER_HOLD = "notify/scheduler";
/** 每一拍的占位:同一数据目录同一时刻只有一个在调度 */
const TICK_HOLD = "notify/tick";

async function runJob(ctx: ServiceContext, def: ScheduleDef, job: ScheduledJobDef, now: Date, manual: boolean, deps: Deps): Promise<JobState> {
  const key = `${ctx.dataRoot}\0${job.id}`;
  if (running.has(key)) throw new ServiceError("notify_busy", `「${job.label}」正在运行,等它跑完再试`);
  // 另一个进程(定时任务所在的后台进程 / 页面手动运行所在的 API 进程)正在跑同一个任务
  // 本进程的检查和登记之间没有 await;跨进程以占位结果为准
  running.add(key);
  let release: Release | null = null;
  try { release = await notifyCoord(ctx.dataRoot).tryHold(jobHold(job.id)); }
  finally { if (!release) running.delete(key); }
  if (!release) throw new ServiceError("notify_busy", `「${job.label}」正在运行,等它跑完再试`);
  const { day, hm } = localClock(now, def.timeZone);
  try {
    const prev = await mutateState(ctx.dataRoot, (s) => { const was = s.jobs[job.id] ?? {}; s.jobs[job.id] = { ...was, status: "running", note: "正在运行" }; return was; });
    try {
      const at = jobAt(await loadSettings(ctx.dataRoot), job);
      const r = checkResult(await withTimeout(job.timeoutMs ?? JOB_TIMEOUT_MS, (signal) => job.run({ ctx, day, now, signal, state: prev.data, manual, at }), `「${job.label}」`));
      const pushNote = await deliver(ctx, job, r.messages, now, hm, manual, deps);
      const note = [r.note ?? (r.messages.length ? `生成 ${r.messages.length} 条` : "没有要提醒的"), pushNote].filter(Boolean).join(";");
      const next: JobState = {
        ...(manual ? { ...(prev.last_day ? { last_day: prev.last_day } : {}) } : { last_day: day }),
        last_run_at: now.toISOString(), status: "ok", note: `${manual ? "手动运行:" : ""}${note}`,
        // 手动运行只是看一眼:不改任务记下的进度(看过的公告、提醒过的判据),否则当天定时那次就没东西可推了
        ...(r.state !== undefined && !manual ? { data: r.state } : prev.data !== undefined ? { data: prev.data } : {}),
      };
      await mutateState(ctx.dataRoot, (s) => { s.jobs[job.id] = next; });
      return next;
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      const n = !manual && prev.attempt?.day === day ? prev.attempt.n + 1 : 1;
      const giveUp = manual || n >= MAX_ATTEMPTS;
      const next: JobState = {
        ...prev, last_run_at: now.toISOString(), status: "failed",
        note: manual ? `手动运行失败:${reason}` : giveUp ? `今天试了 ${n} 次都失败:${reason}` : `第 ${n} 次失败,10 分钟后重试:${reason}`,
        ...(manual ? {} : giveUp ? { last_day: day, attempt: { day, n } } : { attempt: { day, n, retry_after: new Date(now.getTime() + RETRY_AFTER_MS).toISOString() } }),
      };
      await mutateState(ctx.dataRoot, (s) => { s.jobs[job.id] = next; });
      if (!manual && giveUp) {
        await addInbox(ctx.dataRoot, [{ id: newId(), at: now.toISOString(), job: job.id, job_label: job.label, title: `「${job.label}」今天没跑成`, lines: [reason], read: false, kind: "notice" }]);
      }
      if (manual) throw new ServiceError("job_failed", next.note!);
      return next;
    }
  } finally {
    running.delete(key);
    await release().catch(() => { /* 占位到期自己会放 */ });
  }
}

/**
 * 同一数据目录、同一天的门判断同时只发一个。每拍钩子 60 秒超时时,它要的门判断可能还在路上(门判断自己 90 秒才超时);
 * 任务那边或下一拍再要就接着等这一个:不并发再查一遍,也不会让晚到的「没判断出来」盖掉刚判好的结果。
 */
const gateInflight = new Map<string, Promise<GateResult>>();

async function gateFor(ctx: ServiceContext, def: ScheduleDef, day: string, now: Date): Promise<GateResult> {
  const cached = (await loadState(ctx.dataRoot)).gate;
  if (cached && cached.day === day && (cached.status !== "unavailable" || now.getTime() - Date.parse(cached.checked_at) < GATE_RETRY_MS)) {
    return { status: cached.status, reason: cached.reason ?? "" } as GateResult;
  }
  // 从这里到登记进行中的查询之间没有 await:同时到的几次只会有一次真去判断
  const key = `${ctx.dataRoot}\n${day}`;
  const pending = gateInflight.get(key);
  if (pending) return pending;
  const p = (async () => {
    let g: GateResult;
    try {
      g = await withTimeout(GATE_TIMEOUT_MS, (signal) => def.gate({ ctx, day, now, signal }), "判断今天是否运行");
      if (!isObj(g) || !["open", "closed", "unavailable"].includes(String(g.status))) g = { status: "unavailable", reason: "判断结果格式不对" };
    } catch (e) {
      g = { status: "unavailable", reason: e instanceof Error ? e.message : String(e) };
    }
    await mutateState(ctx.dataRoot, (s) => { s.gate = { day, status: g.status, ...(g.reason ? { reason: g.reason } : {}), checked_at: now.toISOString() }; });
    return g;
  })().finally(() => gateInflight.delete(key));
  gateInflight.set(key, p);
  return p;
}

export interface TickReport { day: string; hm: string; due: string[]; gate?: GateResult; ran: { id: string; status: string; note?: string }[]; skipped?: string; beat?: string }

/**
 * 调度一拍:把到点且今天还没跑的任务跑掉。可测 —— 传入 now 和 def 即可,不碰真时钟;
 * 要模拟队列执行中时间往前走,传 clock(每个任务开始前读一次)。
 */
export async function tick(ctx: ServiceContext, opts: { now?: Date; clock?: () => Date; def?: ScheduleDef | null; deps?: Deps } = {}): Promise<TickReport> {
  const def = opts.def === undefined ? currentSchedule() : opts.def;
  const clock = opts.clock ?? (() => opts.now ?? new Date());
  const now = opts.now ?? clock();
  const { day, hm } = localClock(now, def?.timeZone ?? "UTC");
  const report: TickReport = { day, hm, due: [], ran: [] };
  if (!def) return { ...report, skipped: "没有注册定时任务" };
  if (ticking.has(ctx.dataRoot)) return { ...report, skipped: "上一拍还没结束" };
  ticking.add(ctx.dataRoot);
  // 跨进程只让一个调度在跑(同一数据目录开了两个后台时,不推两遍)
  let unlock: Release | null = null;
  try {
    unlock = await notifyCoord(ctx.dataRoot).tryHold(TICK_HOLD);
    if (!unlock) return { ...report, skipped: "另一个后台进程正在调度" };
    if (def.beat) {
      try {
        const note = await withTimeout(BEAT_TIMEOUT_MS, (signal) => def.beat!({ ctx, day, hm, now, signal, gate: () => gateFor(ctx, def, day, now) }), "每拍钩子");
        if (note) report.beat = note;
      } catch (e) {
        report.beat = `出错:${e instanceof Error ? e.message : String(e)}`;
      }
    }
    const settings = await loadSettings(ctx.dataRoot);
    const state = await loadState(ctx.dataRoot);
    const due = def.jobs.filter((j) => {
      const st = state.jobs[j.id];
      if (!jobEnabled(settings, j) || jobAt(settings, j) > hm || st?.last_day === day) return false;
      const retry = st?.attempt?.day === day ? Date.parse(st.attempt.retry_after ?? "") : Number.NaN;
      return !(Number.isFinite(retry) && retry > now.getTime());
    });
    report.due = due.map((j) => j.id);
    if (!due.length) return report;
    // 每天都跑的任务不看开门判断;其余的只在判断为开门时跑。都只有前一种时不去判断(不联网)
    const gated = due.filter((j) => j.everyDay !== true);
    let runnable = due;
    if (gated.length) {
      const gate = await gateFor(ctx, def, day, now);
      report.gate = gate;
      if (gate.status === "unavailable") {
        const noticed = await mutateState(ctx.dataRoot, (s) => {
          const had = s.gate_notice_day === day;
          for (const j of gated) s.jobs[j.id] = { ...(s.jobs[j.id] ?? {}), status: "blocked", note: `今天还没运行:${gate.reason}(15 分钟后再试)` };
          s.gate_notice_day = day;
          return had;
        });
        if (!noticed) {
          await addInbox(ctx.dataRoot, [{ id: newId(), at: now.toISOString(), job: "", job_label: "定时任务", title: "今天的定时任务暂时没运行",
            lines: [gate.reason, "判断不了今天该不该运行时不运行,15 分钟后会再试一次;一直取不到就整天不推。"], read: false, kind: "notice" }]);
        }
        for (const j of gated) report.ran.push({ id: j.id, status: "blocked", note: gate.reason });
        runnable = due.filter((j) => j.everyDay === true);
      } else if (gate.status === "closed") {
        await mutateState(ctx.dataRoot, (s) => {
          for (const j of gated) s.jobs[j.id] = { ...(s.jobs[j.id] ?? {}), last_day: day, status: "skipped", note: `今天不运行:${gate.reason}` };
        });
        for (const j of gated) report.ran.push({ id: j.id, status: "skipped", note: gate.reason });
        runnable = due.filter((j) => j.everyDay === true);
      }
    }
    for (const [i, j] of runnable.entries()) {
      // 前面的任务可能跑了几分钟:每个任务按它开始的时刻算(测试传了 now 就用 now)。
      // 🔴 开市判定和到点条件都是按开拍那一刻算的:队列跑过了午夜(或时钟跳到别的日期)就停,
      //    剩下的留给下一拍按新的一天重新判断 —— 否则周五的「开市」会带到周六,周六被记成跑过(2026-10-11 审计)
      const at = clock();
      const c = localClock(at, def.timeZone);
      if (c.day !== day) {
        for (const rest of runnable.slice(i)) report.ran.push({ id: rest.id, status: "deferred", note: `已经到了 ${c.day},留给下一拍按新的一天重新判断` });
        break;
      }
      if (jobAt(settings, j) > c.hm) { report.ran.push({ id: j.id, status: "deferred", note: "时钟往回调了,还没到点" }); continue; }
      const st = await runJob(ctx, def, j, at, false, opts.deps ?? {}).catch((e): JobState => ({ status: "failed", note: e instanceof Error ? e.message : String(e) }));
      report.ran.push({ id: j.id, status: st.status ?? "ok", ...(st.note ? { note: st.note } : {}) });
    }
    return report;
  } finally {
    await unlock?.().catch(() => { /* 占位到期自己会放 */ });
    ticking.delete(ctx.dataRoot);
  }
}

let schedulerTimer: NodeJS.Timeout | null = null;

/** 后台每分钟一拍。由后台所在的进程启动(单进程形态 = API 入口 main;双进程形态 = worker.ts);`VRA_SCHEDULER=off` 关闭 */
export function startScheduler(ctx: ServiceContext, opts: { intervalMs?: number; firstDelayMs?: number; def?: ScheduleDef | null; log?: (line: string) => void } = {}): () => Promise<void> {
  if (schedulerTimer) return async () => undefined;
  const log = opts.log ?? ((line: string) => console.error(line));
  const beat = () => {
    tick(ctx, opts.def === undefined ? {} : { def: opts.def }).then((r) => {
      if (r.ran.length) log(`[notify] ${r.day} ${r.hm} ${r.ran.map((x) => `${x.id}=${x.status}`).join(" ")}`);
      if (r.beat) log(`[notify] ${r.day} ${r.hm} ${scrubSecrets(r.beat)}`);
    }).catch((e) => log(`[notify] 调度出错:${scrubSecrets(e instanceof Error ? e.message : String(e))}`));
  };
  // 跨进程标记「调度器在跑」:进程活着就一直占着。占不上 = 别的进程也开着调度,
  // 照常起定时器(每一拍的占位保证同一时刻只有一个在调度)
  let releaseOwner: Release | null = null;
  let stopped = false;
  const holding = (async () => {
    try {
      const r = await notifyCoord(ctx.dataRoot).tryHold(SCHEDULER_HOLD);
      if (stopped) await r?.();
      else releaseOwner = r;
    } catch (e) { log(`[notify] 调度标记没建成:${scrubSecrets(e instanceof Error ? e.message : String(e))}`); }
  })();
  const first = setTimeout(beat, opts.firstDelayMs ?? 5_000);
  schedulerTimer = setInterval(beat, opts.intervalMs ?? 60_000);
  first.unref();
  schedulerTimer.unref();
  return () => {
    clearTimeout(first);
    if (schedulerTimer) clearInterval(schedulerTimer);
    schedulerTimer = null;
    stopped = true;
    const r = releaseOwner;
    releaseOwner = null;
    return holding.then(() => r?.()).catch(() => { /* 占位到期自己会放 */ });
  };
}

/** 调度器是否在跑:本进程起了,或另一个进程(双进程形态下的后台进程)正占着调度标记 */
export async function schedulerActive(dataRoot: string): Promise<boolean> {
  if (schedulerTimer !== null) return true;
  try { return await notifyCoord(dataRoot).held(SCHEDULER_HOLD); } catch { return false; }
}

/** 这几个任务里正在跑的(编号);本进程里没在跑的一次问齐有没有别的进程占着,问不到当没在跑 */
async function busyJobs(dataRoot: string, ids: readonly string[]): Promise<Set<string>> {
  const busy = new Set(ids.filter((id) => running.has(`${dataRoot}\0${id}`)));
  const rest = ids.filter((id) => !busy.has(id));
  if (!rest.length) return busy;
  try {
    const held = await notifyCoord(dataRoot).heldAmong(rest.map(jobHold));
    for (const id of rest) if (held.has(jobHold(id))) busy.add(id);
  } catch { /* 问不到:当没在跑 */ }
  return busy;
}

// ---------------------------------------------------------------- 接口

export async function notifyOverview(ctx: ServiceContext, opts: { def?: ScheduleDef | null; platform?: NodeJS.Platform; now?: Date } = {}) {
  const def = opts.def === undefined ? currentSchedule() : opts.def;
  const settings = await loadSettings(ctx.dataRoot);
  const state = await loadState(ctx.dataRoot);
  const inbox = await loadInbox(ctx.dataRoot);
  const bound = await wechatBinding(ctx.dataRoot);
  const jobs = def?.jobs ?? [];
  const busyNow = await busyJobs(ctx.dataRoot, jobs.map((j) => j.id));
  return {
    scheduler: {
      running: await schedulerActive(ctx.dataRoot),
      registered: def !== null,
      time_zone: def?.timeZone ?? null,
      gate_note: def?.gateNote ?? "",
      gate: state.gate ?? null,
      ui_base: uiBase(),
    },
    jobs: jobs.map((j) => {
      const st = state.jobs[j.id] ?? {};
      const busy = busyNow.has(j.id);
      // 记着「运行中」、这个进程里却没在跑:上次跑到一半程序被关掉或重启了,别一直显示运行中
      const cut = st.status === "running" && !busy;
      return {
        id: j.id, label: j.label, description: j.description, default_at: j.at, at: jobAt(settings, j), enabled: jobEnabled(settings, j),
        last_day: st.last_day ?? null, last_run_at: st.last_run_at ?? null,
        status: cut ? "failed" : st.status ?? null, note: cut ? "上次运行没有正常结束(程序中途被关掉或重启);到点会再跑,也可以手动运行" : st.note ?? "",
        running: busy,
      };
    }),
    settings: {
      system: settings.system,
      system_supported: systemSupported(opts.platform),
      quiet: settings.quiet,
      // 提醒发到哪:微信(没接是 null)和群机器人;各自带着上次发到、上次没发到的原因。不含地址原文和任何凭据
      wechat: bound ? wechatStatusOf(bound, opts.now ?? new Date()) : null,
      webhooks: settings.webhooks.map((h) => {
        const mark = state.channels?.[h.id];
        return { id: h.id, kind: h.kind, kind_label: WEBHOOK_RULES[h.kind].label, label: h.label, enabled: h.enabled, url: maskWebhookUrl(h.url), signed: h.kind !== "wecom" && !!h.secret,
          last_ok_at: mark?.ok_at ?? null, last_error: mark?.error ?? null, last_error_at: mark?.error_at ?? null };
      }),
    },
    inbox: { items: inbox.slice(0, 100), unread: inbox.filter((x) => !x.read).length, total: inbox.length },
  };
}

const bad = (msg: string): never => { throw new ServiceError("bad_request", msg); };
const onlyKeys = (b: Record<string, unknown>, keys: string[]) => {
  const extra = Object.keys(b).filter((k) => !keys.includes(k));
  if (extra.length) bad(`不认识的字段:${extra.join(" / ")}`);
};

/** 哪几个数据目录正在发测试消息 */
const testing = new Set<string>();

/** 往一个去处发一条测试消息(system = 系统通知,wechat = 微信,其余是群机器人的编号) */
async function sendTest(ctx: ServiceContext, channel: unknown, def: ScheduleDef | null, deps: Deps, now: Date): Promise<unknown> {
  const settings = await loadSettings(ctx.dataRoot);
  const stamp = def ? `${localClock(now, def.timeZone).day} ${localClock(now, def.timeZone).hm}` : `${now.toISOString().slice(0, 16).replace("T", " ")}(UTC)`;
  const msg: NotifyMessage = { title: "测试消息", lines: [`这是一条测试消息,${stamp} 发出。收到说明这个渠道能用。`], link: "/inbox", dedupeKey: `test:${now.getTime()}` };
  if (channel === "system") {
    if (!systemSupported(deps.platform)) bad(SYSTEM_UNSUPPORTED);
    const outs = await pushAll({ ...settings, system: true, webhooks: [] }, msg, deps);
    return outs[0]!;
  }
  if (channel === "wechat") {
    const outs = await pushEverywhere(ctx, { settings: { ...settings, system: false, webhooks: [] }, wechat: true }, msg, deps, now);
    return outs[0] ?? { channel: "微信", ok: false, error: "还没接微信" };
  }
  const hook = settings.webhooks.find((h) => h.id === channel);
  if (!hook) throw new ServiceError("not_found", "没有这个渠道");
  const outs = await pushEverywhere(ctx, { settings: { ...settings, system: false, webhooks: [{ ...hook, enabled: true }] }, wechat: false }, msg, deps, now);
  return { channel: outs[0]!.channel, ok: outs[0]!.ok, ...(outs[0]!.error ? { error: outs[0]!.error } : {}) };
}

/** 所有写操作的单一入口(POST /notify/<action>) */
export async function notifyAction(ctx: ServiceContext, action: string, body: unknown, opts: { def?: ScheduleDef | null; deps?: Deps; now?: Date } = {}): Promise<unknown> {
  const def = opts.def === undefined ? currentSchedule() : opts.def;
  const deps = opts.deps ?? {};
  const b = isObj(body) ? body : bad("请求体必须是对象");
  switch (action) {
    case "settings": {
      onlyKeys(b, ["system", "quiet", "jobs"]);
      await mutateSettings(ctx.dataRoot, (s) => {
        if (b.system !== undefined) { if (typeof b.system !== "boolean") bad("system 必须是 true / false"); s.system = b.system as boolean; }
        if (b.quiet !== undefined) {
          const q = isObj(b.quiet) ? b.quiet : bad("quiet 必须是对象");
          onlyKeys(q, ["enabled", "from", "to"]);
          if (q.enabled !== undefined && typeof q.enabled !== "boolean") bad("quiet.enabled 必须是 true / false");
          for (const k of ["from", "to"] as const) if (q[k] !== undefined && !(typeof q[k] === "string" && HM.test(q[k] as string))) bad(`quiet.${k} 必须是 HH:MM`);
          s.quiet = { ...s.quiet, ...(q as Partial<Settings["quiet"]>) };
        }
        if (b.jobs !== undefined) {
          const jobs = isObj(b.jobs) ? b.jobs : bad("jobs 必须是对象");
          for (const [id, v] of Object.entries(jobs)) {
            if (!def?.jobs.some((j) => j.id === id)) bad(`没有这个任务:${id}`);
            const o = isObj(v) ? v : bad(`jobs.${id} 必须是对象`);
            onlyKeys(o, ["enabled", "at"]);
            if (o.enabled !== undefined && typeof o.enabled !== "boolean") bad(`jobs.${id}.enabled 必须是 true / false`);
            if (o.at !== undefined && !(typeof o.at === "string" && HM.test(o.at))) bad(`jobs.${id}.at 必须是 HH:MM`);
            s.jobs[id] = { ...(s.jobs[id] ?? {}), ...(o as { enabled?: boolean; at?: string }) };
          }
        }
      });
      return notifyOverview(ctx, { def });
    }
    case "webhooks/add": {
      onlyKeys(b, ["kind", "url", "secret", "label"]);
      if (typeof b.url !== "string" || !b.url.trim()) bad("把群机器人的地址贴进来");
      // 是哪一家由地址认(页面只让用户贴地址);给了 kind 就按给的那家校验
      if (b.kind !== undefined && !isKind(b.kind)) bad("群机器人只接飞书、企业微信和钉钉");
      const kind = (b.kind as WebhookKind | undefined) ?? webhookKindOf(b.url as string)
        ?? bad("这不像飞书、企业微信或钉钉群机器人的地址，检查一下是不是复制全了");
      const url = checkWebhookUrl(kind, b.url as string);
      if (!url) bad(`这不是${WEBHOOK_RULES[kind].label}群机器人的地址(只接受 ${WEBHOOK_RULES[kind].hosts.join(" / ")} 的官方机器人地址)`);
      // 企业微信群机器人没有签名密钥这一项:填了也用不上,别存下来让页面显示成「已签名」
      if (kind === "wecom" && b.secret !== undefined && b.secret !== "") bad("企业微信群机器人没有签名密钥,不用填");
      const secret = b.secret === undefined || b.secret === "" ? undefined : typeof b.secret === "string" && /^[\x21-\x7e]{8,128}$/.test(b.secret.trim()) ? b.secret.trim() : bad("签名密钥格式不对");
      const label = b.label === undefined ? "" : typeof b.label === "string" ? b.label.trim().slice(0, 40) : bad("label 必须是文字");
      const id = newId();
      await mutateSettings(ctx.dataRoot, (s) => {
        if (s.webhooks.length >= 10) bad("最多 10 个群机器人");
        if (s.webhooks.some((h) => h.url === url)) bad("这个机器人已经加过了");
        s.webhooks.push({ id, kind, url: url!, ...(secret ? { secret } : {}), label, enabled: true });
      });
      return { ...(await notifyOverview(ctx, { def })), added: id };
    }
    case "wechat/start": {
      onlyKeys(b, []);
      return wechatStart(ctx.dataRoot, { ...(deps.fetch ? { fetch: deps.fetch } : {}), ...(opts.now ? { now: () => opts.now! } : {}) });
    }
    case "wechat/poll": {
      onlyKeys(b, ["code"]);
      if (b.code !== undefined && typeof b.code !== "string") bad("code 必须是文字");
      return wechatPoll(ctx.dataRoot, b.code as string | undefined, { ...(deps.fetch ? { fetch: deps.fetch } : {}), ...(opts.now ? { now: () => opts.now! } : {}) });
    }
    case "wechat/update": {
      onlyKeys(b, ["enabled"]);
      if (typeof b.enabled !== "boolean") bad("enabled 必须是 true / false");
      await wechatEnable(ctx.dataRoot, b.enabled as boolean);
      return notifyOverview(ctx, { def, ...(opts.now ? { now: opts.now } : {}) });
    }
    case "wechat/remove": {
      onlyKeys(b, []);
      await wechatRemove(ctx.dataRoot);
      return notifyOverview(ctx, { def, ...(opts.now ? { now: opts.now } : {}) });
    }
    case "webhooks/update":
    case "webhooks/remove": {
      onlyKeys(b, action === "webhooks/remove" ? ["id"] : ["id", "enabled", "label"]);
      if (typeof b.id !== "string") bad("缺少 id");
      if (b.enabled !== undefined && typeof b.enabled !== "boolean") bad("enabled 必须是 true / false");
      if (b.label !== undefined && typeof b.label !== "string") bad("label 必须是文字");
      await mutateSettings(ctx.dataRoot, (s) => {
        const i = s.webhooks.findIndex((h) => h.id === b.id);
        if (i < 0) throw new ServiceError("not_found", "没有这个群机器人(可能已经删掉了)");
        if (action === "webhooks/remove") s.webhooks.splice(i, 1);
        else s.webhooks[i] = { ...s.webhooks[i]!, ...(b.enabled !== undefined ? { enabled: b.enabled as boolean } : {}), ...(b.label !== undefined ? { label: (b.label as string).trim().slice(0, 40) } : {}) };
      });
      // 它的「上次发到没有」跟着清掉
      if (action === "webhooks/remove") await mutateState(ctx.dataRoot, (s) => { if (s.channels) delete s.channels[b.id as string]; });
      return notifyOverview(ctx, { def });
    }
    case "test": {
      onlyKeys(b, ["channel"]);
      // 每一条测试都是往外的一次请求:同时只发一条
      if (testing.has(ctx.dataRoot)) throw new ServiceError("rate_limited", "上一条测试还没发完，稍等一下");
      testing.add(ctx.dataRoot);
      try { return await sendTest(ctx, b.channel, def, deps, opts.now ?? new Date()); } finally { testing.delete(ctx.dataRoot); }
    }
    case "jobs/run": {
      onlyKeys(b, ["id"]);
      const job = def?.jobs.find((j) => j.id === b.id);
      if (!job) throw new ServiceError("not_found", "没有这个任务");
      await runJob(ctx, def!, job, opts.now ?? new Date(), true, deps);
      return notifyOverview(ctx, { def });
    }
    case "inbox/read": {
      onlyKeys(b, ["ids", "all"]);
      const ids = b.all === true ? null : Array.isArray(b.ids) && b.ids.every((x) => typeof x === "string") ? new Set(b.ids as string[]) : bad("要么 all:true,要么给 ids");
      await mutateInbox(ctx.dataRoot, (all) => all.map((x) => (ids === null || ids.has(x.id) ? { ...x, read: true } : x)));
      return notifyOverview(ctx, { def });
    }
    case "inbox/clear": {
      onlyKeys(b, []);
      await mutateInbox(ctx.dataRoot, () => []);
      return notifyOverview(ctx, { def });
    }
    default:
      throw new ServiceError("not_found", `没有这个操作:${action.slice(0, 40)}`);
  }
}

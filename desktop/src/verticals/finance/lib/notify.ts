/**
 * 提醒与收件箱的界面数据(后端见 orchestrator/src/notify.ts、notify_wechat.ts 和 finance/schedule.ts)。
 * 提醒除了进收件箱，还能发到用户自己接上的去处：微信、飞书群、企业微信群、钉钉群（系统通知另算，见通知设置页）。
 * 群机器人地址后端只回显打码后的样子;这里也不缓存用户填的原始地址。微信的收发凭据后端从不回显。
 */
import { beijingText, beijingToday, sameBeijingDay } from "../../../core/lib/beijingTime.ts";
export interface NotifyJob {
  id: string;
  label: string;
  description: string;
  default_at: string;
  at: string;
  enabled: boolean;
  last_day: string | null;
  last_run_at: string | null;
  status: "ok" | "failed" | "blocked" | "skipped" | "running" | null;
  note: string;
  running: boolean;
}

export type WebhookKind = "feishu" | "wecom" | "dingtalk";
/** 提醒能接到的四种去处 */
export type ChannelKind = "wechat" | WebhookKind;

export interface NotifyWebhook {
  id: string; kind: WebhookKind; kind_label: string; label: string; enabled: boolean; url: string; signed: boolean;
  /** 上次发到的时间；上次没发到的原因和时间（之后又发到了就清掉） */
  last_ok_at: string | null; last_error: string | null; last_error_at: string | null;
}

/**
 * 微信这条路现在的状态。微信定了两条规矩：用户超过 24 小时没跟它说话就发不过去；说一次话之后最多主动发 10 条。
 * waiting = 扫码接上了，还没在微信里说过话；active = 能发；paused = 要回一句话才能接着发；broken = 要重新扫码。
 */
export interface WechatStatus {
  state: "waiting" | "active" | "paused" | "broken";
  /** false = 用户先停着，提醒不往微信发（接入还留着） */
  enabled: boolean;
  bound_at: string;
  /** active 时：最晚能发到什么时候 */
  until: string | null;
  /** active 时：这一轮还能发几条 */
  remaining: number;
  reason: string | null;
  last_ok_at: string | null; last_error: string | null; last_error_at: string | null;
}

/** 扫码接微信时每问一次的结果。taken = 微信说这个微信已经接过了，我们这边却没有记录 */
export type WechatPoll =
  | { status: "none" | "wait" | "scanned" | "taken" | "bound" }
  | { status: "need_code"; wrong: boolean }
  | { status: "expired"; blocked: boolean };

export interface InboxItem { context?: {type:string;refs:{id:string;date?:string}[]}; id: string; at: string; job: string; job_label: string; title: string; lines: string[]; link?: string; read: boolean; kind: "message" | "notice" }

export interface NotifyOverview {
  scheduler: {
    running: boolean;
    registered: boolean;
    time_zone: string | null;
    gate_note: string;
    gate: { day: string; status: "open" | "closed" | "unavailable"; reason?: string; checked_at: string } | null;
    ui_base: string;
  };
  jobs: NotifyJob[];
  settings: {
    system: boolean;
    system_supported: boolean;
    quiet: { enabled: boolean; from: string; to: string };
    wechat: WechatStatus | null;
    webhooks: NotifyWebhook[];
  };
  inbox: { items: InboxItem[]; unread: number; total: number };
}

export function jobStatusLabel(job: Pick<NotifyJob, "status" | "running">): { text: string; tone: "ok" | "warn" | "bad" | "muted" } {
  if (job.running || job.status === "running") return { text: "运行中", tone: "muted" };
  switch (job.status) {
    case "ok": return { text: "已运行", tone: "ok" };
    case "failed": return { text: "失败", tone: "bad" };
    case "blocked": return { text: "等待中", tone: "warn" };
    case "skipped": return { text: "今天不运行", tone: "muted" };
    default: return { text: "还没运行过", tone: "muted" };
  }
}

/**
 * 四种去处各自怎么接、有什么限制。限制照实写：微信每天要回它一句话、偶尔收下了却没送到；三种群机器人要在电脑上建一次。
 * steps 是接群机器人时照着点的几步（微信是扫码，不用步骤）。
 */
export const CHANNELS: { kind: ChannelKind; label: string; pitch: string; limit: string; steps: string[]; signLabel: string | null }[] = [
  { kind: "wechat", label: "微信", signLabel: null,
    pitch: "手机扫一下就接上，提醒出现在微信的「微信 ClawBot」聊天里。",
    limit: "微信规定：24 小时内你跟它说过话才发得出来，一轮最多发 10 条，每天回它一句话就不会断。偶尔微信收下了却没送到，不能漏的提醒再接一个群。",
    steps: [] },
  { kind: "feishu", label: "飞书群", signLabel: "签名校验密钥",
    pitch: "发到你的一个飞书群里，没有条数限制。",
    limit: "要在电脑版飞书里给群加一个机器人，大约一分钟。群里的人都能看到提醒。",
    steps: [
      "用电脑版飞书，打开要收提醒的群。没有合适的就自己建一个，只有你一个人也行。",
      "点群右上角的「…」→ 设置 → 群机器人 → 添加机器人 → 自定义机器人。",
      "起个名字，点「添加」，把出现的 Webhook 地址复制下来。",
    ] },
  { kind: "wecom", label: "企业微信群", signLabel: null,
    pitch: "发到你的一个企业微信内部群里，不用每天回话。",
    limit: "只有自己企业的内部群能加，要在电脑版企业微信里操作。群里的人都能看到提醒。",
    steps: [
      "用电脑版企业微信，打开一个内部群（群里都是自己企业的人）。",
      "右键这个群 → 管理聊天信息 → 消息推送 → 添加；有的版本在群右上角「…」→ 消息推送（以前叫群机器人）。",
      "起个名字，把出现的 Webhook 地址复制下来。",
    ] },
  { kind: "dingtalk", label: "钉钉群", signLabel: "加签密钥（SEC 开头）",
    pitch: "发到你的一个钉钉群里，不用每天回话。",
    limit: "要在电脑版钉钉里给群加一个机器人。群里的人都能看到提醒。",
    steps: [
      "用电脑版钉钉，打开要收提醒的群。",
      "点群右上角的「群设置」→ 机器人 → 添加机器人 → 自定义。",
      "起个名字，安全设置选「加签」，点「完成」。",
      "把出现的 Webhook 地址复制下来。下一步还要填「加签」那一栏 SEC 开头的密钥，在这个机器人的设置里能再看到。",
    ] },
];
export const channelOf = (kind: ChannelKind) => CHANNELS.find((c) => c.kind === kind)!;

/** 贴进来的地址是哪一家的群机器人（只看开头，够给用户当场回一句「认出来了」；真正的校验在后端） */
export function webhookKindOf(raw: string): WebhookKind | null {
  const url = raw.trim();
  if (/^https:\/\/open\.(feishu\.cn|larksuite\.com)\/open-apis\/bot\/v2\/hook\/[A-Za-z0-9-]{8,}$/.test(url)) return "feishu";
  if (/^https:\/\/qyapi\.weixin\.qq\.com\/cgi-bin\/webhook\/send\?key=[A-Za-z0-9_-]{8,}$/.test(url)) return "wecom";
  if (/^https:\/\/oapi\.dingtalk\.com\/robot\/send\?access_token=[A-Za-z0-9_-]{8,}$/.test(url)) return "dingtalk";
  return null;
}

/** 「今天 21:30」「明天 09:00」「12-27 09:00」：微信还能发到什么时候 */
export function untilText(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const day = beijingToday(d), today = beijingToday(now), tomorrow = beijingToday(new Date(now.getTime() + 24 * 3600_000));
  return `${day === today ? "今天" : day === tomorrow ? "明天" : beijingText(d, "md")} ${beijingText(d, "time")}`;
}

/** 微信这一行写什么。attention = 要用户做点什么才能接着发 */
export function wechatLine(w: WechatStatus, now = new Date()): { text: string; attention: boolean } {
  if (w.enabled === false) return { text: "已停用，不往微信发。", attention: false };
  if (w.state === "active") return { text: `能发到${w.until ? untilText(w.until, now) : ""}，这一轮还能发 ${w.remaining} 条`, attention: false };
  if (w.state === "waiting") return { text: "还差一步：去微信里给「微信 ClawBot」发一句话", attention: true };
  if (w.state === "broken") return { text: "微信那边断开了，要重新扫码", attention: true };
  return { text: w.reason?.includes("24 小时") ? "超过 24 小时没回话，去微信里回它一句就续上" : "微信这一轮不让再发了，去微信里回它一句就续上", attention: true };
}

/**
 * 群机器人平台拒收时回的是错误码和一句原话。常见的几种换成一句能照着做的话；不认识的返回 null（页面照原话显示，再列常见原因）。
 * 码和原话各认一遍：飞书 19001 地址无效、19021 签名不对、19022 来源不在白名单、19024 关键词不匹配；企业微信 93000 地址无效、45009 太频繁；
 * 钉钉 300001 / 300005 地址无效、410100 / 302033 太频繁；签名、关键词、白名单三样都是 310000，只能看原话分（中英文都回过）。
 */
export function hookErrorHint(kind: WebhookKind, error: string): string | null {
  const has = (code: string, words: RegExp) => new RegExp(`(^|\\D)${code}(\\D|$)`).test(error) || words.test(error);
  if (kind === "feishu") {
    if (has("19001", /access token invalid/i)) return "飞书说这个地址无效：可能没复制全，或者这个机器人已经被删掉了。回飞书重新复制一次地址。";
    if (has("19021", /sign match fail/i)) return "飞书说签名不对：机器人开了「签名校验」，密钥没填或者填错了。";
    if (has("19024", /key ?words? not found/i)) return "飞书说关键词对不上：机器人的安全设置选了「自定义关键词」，提醒里没有那个词。把安全设置改成不设，或改用「签名校验」。";
    if (has("19022", /ip not allowed/i)) return "飞书说来源不在白名单里：机器人的安全设置选了「IP 白名单」。把它改成不设，或改用「签名校验」。";
  } else if (kind === "wecom") {
    if (has("93000", /invalid webhook url/i)) return "企业微信说这个地址无效：可能没复制全，或者这个机器人已经被删掉了。回企业微信重新复制一次地址。";
    if (has("45009", /freq out of limit/i)) return "企业微信说发得太频繁了：每个机器人一分钟最多 20 条，等一分钟再试。";
  } else {
    if (has("30000[15]", /token is not exist|token ?不存在/i)) return "钉钉说这个地址无效：可能没复制全，或者这个机器人已经被删掉了。回钉钉重新复制一次地址。";
    if (/key ?words? not in content|关键词/i.test(error)) return "钉钉说关键词对不上：机器人的安全设置选了「自定义关键词」，提醒里没有那个词。把安全设置改成「加签」，再把 SEC 开头的密钥填上。";
    if (/not in whitelist|白名单/i.test(error)) return "钉钉说来源不在允许的 IP 里：机器人的安全设置选了「IP 地址」。把它改成「加签」，再把 SEC 开头的密钥填上。";
    if (/sign not match|invalid timestamp|签名/i.test(error)) return "钉钉说签名不对：机器人选了「加签」，SEC 开头的密钥没填或者填错了。密钥没错的话，看看这台电脑的时间准不准。";
    if (has("(410100|302033)", /send too fast|限流/i)) return "钉钉说发得太频繁了：每个机器人一分钟最多 20 条，超过要停 10 分钟，过一会儿再试。";
  }
  return null;
}

/** 这个去处上一次发到没有（后端的规矩：发到了就把之前没发到的原因清掉，所以有原因就是最近一次没发到） */
export function lastSent(c: { last_ok_at: string | null; last_error: string | null; last_error_at: string | null; kind?: WebhookKind }, now = new Date()): { text: string; failed: boolean } | null {
  if (c.last_error) return { text: `上次没发到${c.last_error_at ? `（${formatInboxTime(c.last_error_at, now)}）` : ""}：${(c.kind && hookErrorHint(c.kind, c.last_error)) ?? c.last_error}`, failed: true };
  if (c.last_ok_at) return { text: `上次发到 ${formatInboxTime(c.last_ok_at, now)}`, failed: false };
  return null;
}

/**
 * 提醒除了站内还发到哪：各页上那一小句用。
 * none = 哪儿都没接；ok = 接着、能发；attention = 接了但现在发不出去（要回话、要重新扫码、上次没发到）。
 */
export function channelBrief(s: Pick<NotifyOverview["settings"], "wechat" | "webhooks">, now = new Date()): { state: "none" | "ok" | "attention"; text: string; detail: string } {
  const hooks = s.webhooks.filter((h) => h.enabled);
  const wx = s.wechat && s.wechat.enabled !== false ? s.wechat : null;
  const names = [...(wx ? ["微信"] : []), ...new Set(hooks.map((h) => h.kind_label + "群"))];
  if (!names.length) return { state: "none", text: "发到微信 / 飞书", detail: "现在提醒只在这台电脑上看得到。接到微信、飞书、企业微信或钉钉，手机上也能收到，本程序开着就会发。" };
  const w = wx ? wechatLine(wx, now) : null;
  if (w?.attention) return { state: "attention", text: wx!.state === "paused" ? "微信要回一句话" : wx!.state === "waiting" ? "微信还差一步" : "微信要重新扫码", detail: w.text };
  if (wx?.last_error) return { state: "attention", text: "微信上次没发到", detail: wx.last_error };
  const failed = hooks.find((h) => h.last_error);
  if (failed) return { state: "attention", text: `${failed.kind_label}群上次没发到`, detail: hookErrorHint(failed.kind, failed.last_error!) ?? failed.last_error! };
  return { state: "ok", text: `同时发到${names.join("、")}`, detail: w ? `微信${w.text}。` : "" };
}

/** 按北京时间显示(收件箱时间是 UTC ISO) */
export function formatInboxTime(iso: string, now = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return beijingText(d, sameBeijingDay(d, now) ? "time" : "md-time");
}

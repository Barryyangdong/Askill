/**
 * 把提醒接到微信、飞书群、企业微信群或钉钉群：一步一步来，一屏只做一件事。
 * - 微信：扫码（手机上显示数字就填回来）→ 在微信里跟它说一句话 → 接上。在手机上接的（远程访问），码就在自己手里没法扫：
 *   教他截图、再从微信「扫一扫」的相册里选；切去微信时网页会停住，后端替它把码问到底（notify_wechat.ts 的 follow）；
 * - 三种群：照着几步在电脑上给群加一个机器人 → 把地址贴进来（是哪一家自动认；钉钉还要加签密钥）→ 当场发一条测试，问收到没有。
 * 限制照实说：微信每天要回它一句话、一个微信只能接一个智能体、有时收下了却没送到；群里的人都能看到提醒。
 */
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Loader2 } from "lucide-react";

import { isImeComposing } from "../../../../core/lib/hotkeys";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Field";
import { ApiError, backend } from "@/lib/backend";
import { channelOf, hookErrorHint, wechatLine, webhookKindOf, type ChannelKind, type NotifyOverview, type WebhookKind, type WechatPoll } from "@/lib/notify";
import { publishNotify } from "@/hooks/useNotifyUnread";
import { QrCode } from "./QrCode";
import { QrPicture } from "./QrPicture";
import { currentScanEnv, type ScanEnv } from "./scanEnv";
import { useChannels } from "./useChannels";
import { useDialogFocus } from "./useDialogFocus";
import "./notifyChannels.css";

export type ConnectStep =
  | { at: "wechat-scan" }
  | { at: "wechat-talk" }
  | { at: "hook-guide"; kind: WebhookKind }
  | { at: "hook-paste"; kind: WebhookKind }
  | { at: "hook-check"; kind: WebhookKind; id: string; sent: { ok: boolean; error?: string }; missed?: boolean }
  | { at: "done"; kind: ChannelKind };

const errText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : String(e));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** 一直没人扫：自动换这么多张就停下（一张不到两分钟），等人点了再换。页面开着忘了关，不能没完没了地向微信要码 */
export const AUTO_RENEWS = 3;
/** 连着这么多次没问到（断了网、服务正在重启）就停下，等人点了再试 */
const MAX_FAILS = 5;
/** 等对方说第一句话时多久看一次：头两分钟勤一点，之后慢慢放慢 */
export const talkGap = (waitedMs: number): number => (waitedMs < 120_000 ? 2_500 : waitedMs < 600_000 ? 10_000 : 30_000);

/** 从哪一步开始：微信已经扫过码、只差说一句话的，直接到那一步 */
export function firstStep(start: ChannelKind, settings: NotifyOverview["settings"] | null): ConnectStep {
  if (start === "wechat") return settings?.wechat?.state === "waiting" ? { at: "wechat-talk" } : { at: "wechat-scan" };
  return { at: "hook-guide", kind: start };
}

/** 密钥那一格要不要摆出来：钉钉的机器人必须选一种安全设置，直接摆着；飞书开了签名校验才要，点一下再出来；企业微信没有这一项 */
const asksSecret = (kind: WebhookKind, opened: boolean): boolean => channelOf(kind).signLabel !== null && (opened || kind === "dingtalk");

/** 群机器人加好以后、贴地址之前要知道的一句 */
const GUIDE_NOTE: Record<WebhookKind, string> = {
  feishu: "安全设置可以不动。选了「签名校验」的话，下一步把密钥一起填上；别只选「自定义关键词」，提醒会被挡掉。",
  wecom: "地址本身就能往群里发消息，别发给别人。",
  dingtalk: "钉钉一定要选一种安全设置，选「加签」最省事；别只选「自定义关键词」，提醒会被挡掉。",
};

function Steps({ n, of, children }: { n: number; of: number; children: ReactNode }) {
  return <p className="nc-step"><span className="num">{n} / {of}</span>{children}</p>;
}

/** 扫码停下来等人点的两种情形：换了几张都没人扫、连着几次没问到 */
type Stopped = "expired" | "failed";

/** 扫码那一屏下面的一句状态。手机上接的，还没扫时不用这一句（下面列着怎么扫） */
function scanLine(poll: WechatPoll, note: string, phone: boolean): { text: string; busy?: boolean } {
  if (poll.status === "scanned") return { text: phone ? "扫到了。在微信里点「连接」。" : "扫到了。在手机上点「连接」。", busy: true };
  if (poll.status === "need_code") return { text: poll.wrong ? "数字不对，再看一眼微信里显示的。" : "微信里显示了一串数字，填在下面。" };
  return { text: note || (phone ? "" : "打开手机微信，扫一扫这个码。") };
}

/** 在手机上接：码在自己手里，没法拿它扫自己。微信自带的浏览器里能长按识别，别的浏览器要截图再从相册选 */
const THEN = "点「连接」，再给「微信 ClawBot」发一句话。它回你，就是接上了。";
const ON_PHONE = ["截一张屏，或者长按上面的码存到相册。", "打开微信「扫一扫」，点「相册」，选这张图。", THEN];
const IN_WECHAT = ["长按上面的码，点「识别图中的二维码」。没有这一项，就截一张屏，用「扫一扫」里的「相册」选它。", THEN];

function Guide({ steps }: { steps: string[] }) {
  return <ol className="nc-guide">{steps.map((s, i) => <li key={i}><span className="num">{i + 1}</span>{s}</li>)}</ol>;
}

export function ConnectChannel({ start, onClose, onBack, preview }: {
  start: ChannelKind;
  onClose: () => void;
  /** 给了就在第一步多一个「换一种方式」（回到去处的列表） */
  onBack?: () => void;
  /** 单测直接看某一步的样子（不发请求） */
  preview?: { step: ConnectStep; qr?: string; poll?: WechatPoll; stopped?: Stopped; settings?: NotifyOverview["settings"]; env?: ScanEnv };
}) {
  const live = useChannels();
  const env = useMemo(() => preview?.env ?? currentScanEnv(), [preview]);
  const settings = preview?.settings ?? live.settings;
  const [step, setStep] = useState<ConnectStep>(() => preview?.step ?? firstStep(start, settings));
  const [qr, setQr] = useState<string | null>(preview?.qr ?? null);
  const [poll, setPoll] = useState<WechatPoll>(preview?.poll ?? { status: "wait" });
  const [note, setNote] = useState("");
  const [stopped, setStopped] = useState<Stopped | null>(preview?.stopped ?? null);
  const [round, setRound] = useState(0);
  const [code, setCode] = useState("");
  const [url, setUrl] = useState("");
  const [secret, setSecret] = useState("");
  const [withSecret, setWithSecret] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [tested, setTested] = useState("");
  const typed = useRef<((code: string) => void) | null>(null);
  // 扫码、等说话这两段一旦开始就不该因为别处重画而重来：重取用的函数经 ref 拿，不进依赖
  const refreshRef = useRef(live.refresh);
  refreshRef.current = live.refresh;
  const refresh = () => refreshRef.current();
  const box = useDialogFocus(step.at);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy && !isImeComposing(e)) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  // 扫码：要一张码，然后一直问「扫了没有」，直到接上、微信说已经接过了、或者这一屏关掉
  useEffect(() => {
    if (preview || step.at !== "wechat-scan") return;
    const stop = new AbortController();
    let alive = true;
    void (async () => {
      let fresh = true, expires = 0, renews = 0, fails = 0, pin: string | undefined;
      while (alive) {
        if (fresh) {
          setQr(null); setPoll({ status: "wait" });
          try { const got = await backend.notifyWechatStart(); if (!alive) return; setQr(got.qr); expires = Date.parse(got.expires_at); fresh = false; setError(""); }
          catch (e) { if (!alive) return; setError(errText(e)); if (++fails >= MAX_FAILS) { setStopped("failed"); return; } await sleep(3500); continue; }
        }
        let r: WechatPoll;
        const began = Date.now();
        try { r = await backend.notifyWechatPoll(pin, stop.signal); } catch { if (!alive) return; if (++fails >= MAX_FAILS) { setStopped("failed"); return; } await sleep(2000); continue; }
        pin = undefined; fails = 0;
        if (!alive) return;
        if (r.status === "bound") { await refresh(); if (alive) setStep({ at: "wechat-talk" }); return; }
        if (r.status === "taken") { setPoll(r); return; }
        if (r.status === "expired" || r.status === "none" || (r.status === "wait" && Date.now() > expires)) {
          if (++renews > AUTO_RENEWS) { setStopped("expired"); setPoll({ status: "wait" }); return; }
          setNote(r.status === "expired" && r.blocked ? "数字输错太多次，换了一张新码，重新扫。" : env.mobile ? "上一张码过期了，换了一张新的，要重新截图。" : "上一张码过期了，换了一张新的。");
          fresh = true; await sleep(3200); continue;
        }
        setPoll(r);
        // 微信里显示了数字：等用户填了再问，不空转
        if (r.status === "need_code") { pin = await new Promise<string>((resolve) => { typed.current = resolve; }); typed.current = null; if (!alive) return; setPoll({ status: "scanned" }); continue; }
        if (Date.now() - began < 1200) await sleep(1200);
      }
    })();
    return () => { alive = false; stop.abort(); typed.current?.(""); };
    // 只在进到这一步、或点了「重新扫码」「换一张新码」时重来（env 一直不变）
  }, [preview, step.at, round, env]);

  // 扫完码：等用户在微信里说第一句话（微信规定对方先开口才能发）
  useEffect(() => {
    if (preview || step.at !== "wechat-talk") return;
    let alive = true;
    void (async () => {
      const began = Date.now();
      let replying = 0;
      while (alive) {
        const data = await refresh().catch(() => null);
        if (!alive) return;
        const w = data?.settings.wechat;
        if (data && !w) { setStep({ at: "wechat-scan" }); return; }
        // 收到他的话会马上回一句：等到知道那一句送到没有再往下走，最多多等几拍
        if (w?.state === "active" && (w.last_ok_at || w.last_error || ++replying > 3)) { setStep({ at: "done", kind: "wechat" }); return; }
        if (w?.state === "broken") { setNote("微信那边断开了，重新扫一次。"); setStep({ at: "wechat-scan" }); return; }
        await sleep(talkGap(Date.now() - began));
      }
    })();
    return () => { alive = false; };
    // 只在进到这一步时开始等
  }, [preview, step.at]);

  const addHook = async (e: FormEvent) => {
    e.preventDefault();
    if (step.at !== "hook-paste" || busy) return;
    setBusy(true); setError("");
    try {
      // 地址只在这次请求里带上；加成功就清空输入框，页面上不留原文。密钥那一格没摆出来（换成了别家的地址）时不带
      const key = asksSecret(webhookKindOf(url) ?? step.kind, withSecret) ? secret.trim() : "";
      const added = await backend.notifyAddWebhook({ url: url.trim(), ...(key ? { secret: key } : {}) });
      publishNotify(added);
      setUrl(""); setSecret("");
      const kind = added.settings.webhooks.find((h) => h.id === added.added)?.kind ?? step.kind;
      const sent = await backend.notifyTest(added.added).catch((err) => ({ ok: false, error: errText(err) }));
      setStep({ at: "hook-check", kind, id: added.added, sent: { ok: sent.ok, ...(sent.ok ? {} : { error: sent.error ?? "原因不明" }) } });
    } catch (err) { setError(errText(err)); } finally { setBusy(false); }
  };
  const dropHook = async (id: string, kind: WebhookKind) => {
    setBusy(true);
    try { publishNotify(await backend.notifyAction("webhooks/remove", { id })); } catch { /* 已经不在了也一样回去重来 */ }
    setBusy(false); setError(""); setStep({ at: "hook-paste", kind });
  };
  const test = async (channel: string, where: string) => {
    setBusy(true); setTested("发送中…");
    try { const r = await backend.notifyTest(channel); setTested(r.ok ? `发出去了，去${where}看一眼。` : settings?.wechat?.last_error ? "这一条也没有发到。" : ""); void refresh(); }
    catch (e) { setTested(`没发到：${errText(e)}`); } finally { setBusy(false); }
  };

  if (step.at === "wechat-scan") {
    const taken = poll.status === "taken";
    const line = stopped === "expired" ? { text: "这张码过期了。要接着扫，换一张新的。" }
      : stopped ? { text: qr ? "没问到扫码结果，先停在这里。" : "没取到二维码。" } : scanLine(poll, note, env.mobile);
    // 手机上还没扫时列着怎么扫；扫到了、要填数字、停下来等人点时只留那一句状态
    const guide = env.mobile && !stopped && poll.status === "wait";
    const Code = env.mobile ? QrPicture : QrCode;
    // 手机上填数字时键盘要占半屏，码也用不着了，收起来
    const showCode = (qr || !stopped) && !(env.mobile && poll.status === "need_code");
    const again = () => { setNote(""); setError(""); setStopped(null); setPoll({ status: "wait" }); setRound((n) => n + 1); };
    return <Dialog ref={box} title="接到微信" label="接到微信" width={420} onClose={onClose} bodyClassName="space-y-3"
      onSubmit={(e) => { e.preventDefault(); if (/^\d+$/.test(code.trim())) { typed.current?.(code.trim()); setCode(""); } }}
      footer={taken ? <>
        {onBack && <Button onClick={onBack}>换一种方式</Button>}
        <Button variant="primary" onClick={again}>重新扫码</Button>
      </> : stopped === "expired" ? <Button variant="primary" onClick={again}>换一张新码</Button> : stopped ? <>
        {onBack && <Button onClick={onBack}>换一种方式</Button>}
        <Button variant="primary" onClick={again}>再试一次</Button>
      </> : poll.status === "need_code" ? <Button type="submit" variant="primary" disabled={!/^\d+$/.test(code.trim())}>确认</Button> : undefined}>
      <Steps n={1} of={2}>{env.mobile ? "用微信扫这张码" : "用手机微信扫码"}</Steps>
      {taken ? <div className="space-y-2">
        <p className="text-1">微信说已经接过了，这边却没有记录。</p>
        <p>在微信里打开「我 → 设置 → 插件 → 微信 ClawBot」，点解除绑定，再回来扫一次。也可以改接飞书群、企业微信群或钉钉群。</p>
      </div> : <>
        {showCode && <div className="nc-qr" data-dim={!!stopped || poll.status !== "wait" || undefined}>
          {qr ? <Code text={qr} size={196} label="接到微信的二维码" /> : <div className="nc-qr-wait" role="status" aria-label="正在取二维码"><Loader2 className="animate-spin" aria-hidden="true" /></div>}
        </div>}
        {line.text && <p role="status" className="nc-status">{line.busy && <Loader2 className="animate-spin" aria-hidden="true" />}{line.text}</p>}
        {guide && <Guide steps={env.inWechat ? IN_WECHAT : ON_PHONE} />}
        {poll.status === "need_code" && <Input aria-label="微信里显示的数字" inputMode="numeric" autoComplete="one-time-code" autoFocus value={code} onChange={(e) => setCode(e.target.value)} placeholder="微信里显示的数字" block className="num text-center" />}
        {error && <p role="alert" className="text-caption alert-error">{error}</p>}
        {(qr || !stopped) && poll.status === "wait" && <p className="text-caption text-3">{env.mobile ? "微信里要是显示一串数字，回到这里填上。" : "扫完在手机上点「连接」。"}一个微信只能接一个智能体：已经接了 Kimi、WorkBuddy 这类的，再接这里会把它顶掉。</p>}
      </>}
    </Dialog>;
  }

  if (step.at === "wechat-talk") {
    return <Dialog ref={box} title="接到微信" label="接到微信" width={420} onClose={onClose} bodyClassName="space-y-3">
      <Steps n={2} of={2}>在微信里跟它说一句话</Steps>
      <p className="text-1">打开微信，聊天列表里多了一个「微信 ClawBot」。给它发任意一句话，比如「在吗」。</p>
      <p>微信规定对方先开口，它才能给你发消息。你一说话，这里就自动接上。</p>
      <p role="status" className="nc-status"><Loader2 className="animate-spin" aria-hidden="true" />等你发第一句话…</p>
      <p className="text-caption text-3">没看到「微信 ClawBot」：把微信更新到最新版，再看聊天列表。</p>
    </Dialog>;
  }

  if (step.at === "hook-guide") {
    const c = channelOf(step.kind);
    return <Dialog ref={box} title={`接到${c.label}`} label={`接到${c.label}`} width={480} onClose={onClose} bodyClassName="space-y-3"
      footer={<>
        {onBack && <Button onClick={onBack}>换一种方式</Button>}
        <Button variant="primary" onClick={() => { setError(""); setStep({ at: "hook-paste", kind: step.kind }); }}>地址复制好了</Button>
      </>}>
      <Steps n={1} of={3}>在电脑上给群加一个机器人</Steps>
      <Guide steps={c.steps} />
      <p className="text-caption text-3">{GUIDE_NOTE[step.kind]}</p>
    </Dialog>;
  }

  if (step.at === "hook-paste") {
    const c = channelOf(step.kind);
    const seen = url.trim() ? webhookKindOf(url) : null;
    const kind = seen ?? step.kind;
    const signLabel = channelOf(kind).signLabel;
    return <Dialog ref={box} title={`接到${c.label}`} label={`接到${c.label}`} width={480} onClose={busy ? undefined : onClose} onSubmit={addHook} bodyClassName="space-y-3"
      footer={<>
        <Button onClick={() => setStep({ at: "hook-guide", kind: step.kind })} disabled={busy}>上一步</Button>
        <Button type="submit" variant="primary" loading={busy} disabled={!seen}>{busy ? "正在发测试…" : "接上并发一条测试"}</Button>
      </>}>
      <Steps n={2} of={3}>{kind === "dingtalk" ? "把地址和密钥贴进来" : "把地址贴进来"}</Steps>
      <Input aria-label="机器人的 Webhook 地址" type="password" autoComplete="off" spellCheck={false} autoFocus value={url} onChange={(e) => { setUrl(e.target.value); setError(""); }}
        placeholder="把刚才复制的地址贴在这里" block className="font-mono" />
      <p role="status" className={`text-caption ${url.trim() && !seen ? "text-warn" : "text-3"}`}>
        {!url.trim() ? "飞书的地址以 https://open.feishu.cn 开头，企业微信的以 https://qyapi.weixin.qq.com 开头，钉钉的以 https://oapi.dingtalk.com 开头。"
          : seen ? `认出来了：${channelOf(seen).label}的机器人。`
          : "这不像飞书、企业微信或钉钉群机器人的地址，检查一下是不是复制全了。"}
      </p>
      {signLabel && (asksSecret(kind, withSecret)
        ? <Input aria-label={signLabel} type="password" autoComplete="off" spellCheck={false} value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={signLabel} block className="font-mono" />
        : <Button variant="link" onClick={() => setWithSecret(true)}>开了签名校验？把密钥也填上</Button>)}
      {error && <p role="alert" className="text-caption alert-error">{error}</p>}
    </Dialog>;
  }

  if (step.at === "hook-check") {
    const c = channelOf(step.kind);
    const platform = c.label.replace(/群$/, "");
    const failed = !step.sent.ok || step.missed;
    // 平台回的错误码认得出来的：只说那一条该怎么办；认不出来的照原话，再列常见原因
    const known = step.sent.ok ? null : hookErrorHint(step.kind, step.sent.error ?? "");
    return <Dialog ref={box} title={`接到${c.label}`} label={`接到${c.label}`} width={480} onClose={busy ? undefined : onClose} bodyClassName="space-y-3"
      footer={failed ? <>
        <Button onClick={onClose} disabled={busy}>先这样</Button>
        <Button variant="primary" loading={busy} onClick={() => void dropHook(step.id, step.kind)}>删掉重新贴</Button>
      </> : <>
        <Button onClick={() => setStep({ ...step, missed: true })}>没收到</Button>
        <Button variant="primary" onClick={() => setStep({ at: "done", kind: step.kind })}>收到了</Button>
      </>}>
      <Steps n={3} of={3}>看看群里收到没有</Steps>
      {!failed ? <p className="text-1">测试消息发出去了。去群里看一眼：有没有一条「测试消息」？</p> : known ? <>
        <p className="text-1">测试消息没发出去。</p>
        <p>{known}</p>
        <p className="text-caption text-3">平台的原话：{step.sent.error}</p>
      </> : step.sent.ok ? <>
        {/* 平台收下了却没看到：不是签名、关键词的事（那两种平台会直接拒收），多半是看错了群 */}
        <p className="text-1">{platform}那边说收到了，群里却没有。</p>
        <ul className="nc-why">
          <li>这个地址可能是另一个群的机器人：回{platform}看看这个机器人加在哪个群里。</li>
          <li>消息有时晚几秒才到，再看一眼。</li>
        </ul>
      </> : <>
        <p className="text-1">测试消息没发出去：{step.sent.error}</p>
        <ul className="nc-why">
          {step.kind === "feishu" && <li>机器人的安全设置选了「自定义关键词」：提醒里没有那个词会被挡掉。改成不设，或选「签名校验」并把密钥填上。</li>}
          {step.kind === "feishu" && <li>选了「签名校验」但没填密钥，或密钥填错了。</li>}
          {step.kind === "dingtalk" && <li>机器人的安全设置没选「加签」，或者 SEC 开头的密钥没填、填错了。</li>}
          <li>地址不是这个群的，或者机器人已经被移出群。</li>
          {step.kind !== "feishu" && <li>{platform}每个机器人一分钟最多发 20 条，刚才是不是连着试了很多次。</li>}
        </ul>
      </>}
    </Dialog>;
  }

  const c = channelOf(step.kind);
  const w = settings?.wechat;
  // 收到了他的话，回他的那一句（或者刚发的测试）却没送到：不说「接上了」。下一条送到了，这里自己换成接上了
  if (step.kind === "wechat" && w?.last_error) {
    return <Dialog ref={box} title="接到微信" label="接到微信" width={440} onClose={onClose} bodyClassName="space-y-3"
      footer={<>
        <Button onClick={() => void test("wechat", "微信")} disabled={busy}>发一条测试</Button>
        {onBack ? <Button variant="primary" onClick={onBack}>再接一个群</Button> : <Button variant="primary" onClick={onClose}>知道了</Button>}
      </>}>
      <p className="text-1">{w.last_ok_at ? "刚才那一条没有发到。" : "你的话收到了，回你的那一句却没有发到。"}</p>
      <p>{w.last_error.replace(/。?$/, "。")}</p>
      {tested && <p role="status" className="text-caption text-1">{tested}</p>}
    </Dialog>;
  }
  return <Dialog ref={box} title="接上了" label="接上了" width={440} onClose={onClose} bodyClassName="space-y-3"
    footer={<>
      {step.kind === "wechat" && <Button onClick={() => void test("wechat", "微信")} disabled={busy}>发一条测试</Button>}
      <Button variant="primary" onClick={onClose}>完成</Button>
    </>}>
    <p className="text-1">以后条件满足、定时提醒到点，都会同时发到{step.kind === "wechat" ? "微信的「微信 ClawBot」" : `这个${c.label}`}。</p>
    {step.kind === "wechat" ? <>
      <p>{c.limit}</p>
      {w?.state === "active" && <p className="text-caption text-3">现在{wechatLine(w).text}。</p>}
    </> : <p>群里的人都能看到提醒。想停掉，在「设置 → 通知」里删掉这个机器人。</p>}
    {tested && <p role="status" className="text-caption text-1">{tested}</p>}
  </Dialog>;
}

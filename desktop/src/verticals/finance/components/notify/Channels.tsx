/**
 * 提醒发到哪：
 * - ChannelList：一张表。站内消息、微信、群机器人各一行，接着的写现在发不发得出去、上次发到没有；没接的写怎么接、有什么限制。
 *   设置 → 通知里直接摆着，别的页面点那一小句也是它。
 * - ChannelChip：各页上的一小句（「发到微信 / 飞书」「同时发到微信」「微信要回一句话」），点开就地接、就地管，不用跑去设置。
 * - ChannelHint：接在一句话后面的半句（「想在手机上也收到，可以接到微信、飞书群、企业微信群或钉钉群。」），只在什么都没接时出现：
 *   放在「刚设好一条提醒」的那一刻，这时候最想知道人不在电脑前怎么收到。它只管叫人打开，对话框由页面上那一个 ChannelChip 出 ——
 *   它待的地方（比如专属盯盘的看板）来了新读数会整块换掉，对话框跟它住在一起的话，扫码扫到一半会自己消失。
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CircleAlert, Send, Trash2 } from "lucide-react";

import { isImeComposing } from "../../../../core/lib/hotkeys";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { IconButton } from "@/components/ui/IconButton";
import { Switch } from "@/components/ui/Switch";
import { Tooltip } from "@/components/ui/Tooltip";
import { ApiError, backend } from "@/lib/backend";
import { CHANNELS, channelBrief, hookErrorHint, lastSent, wechatLine, type ChannelKind, type NotifyOverview, type WebhookKind } from "@/lib/notify";
import { publishNotify } from "@/hooks/useNotifyUnread";
import { cn } from "@/lib/utils";
import { ConnectChannel } from "./ConnectChannel";
import { useChannels } from "./useChannels";
import { useDialogFocus } from "./useDialogFocus";
import "./notifyChannels.css";

const errText = (e: unknown) => (e instanceof ApiError || e instanceof Error ? e.message : String(e));

/** 表里的按钮怎么落到后端：通知设置页用它自己那套（带读写先后的保护），别处用 useChannelOps */
export interface ChannelOps {
  /** 写一次（停用、删除、断开）：成功回 true，新的全貌由提供方收好 */
  act: (action: string, body: Record<string, unknown>) => Promise<boolean>;
  test: (channel: string) => Promise<{ ok: boolean; error?: string }>;
  busy: boolean;
}

/** 不在通知设置页里时用的那一套：直接写后端，回来的全貌放进共用的查询缓存 */
export function useChannelOps(): ChannelOps & { error: string } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return {
    busy, error,
    act: async (action, body) => {
      setBusy(true); setError("");
      try { publishNotify(await backend.notifyAction(action, body)); return true; }
      catch (e) { setError(errText(e)); return false; } finally { setBusy(false); }
    },
    test: async (channel) => {
      setBusy(true);
      try { return await backend.notifyTest(channel); }
      catch (e) { return { ok: false, error: errText(e) }; } finally { setBusy(false); }
    },
  };
}

/** 反复扫码容易让微信几天都不送消息（见 notify_wechat.ts 开头）：只想停一停的，别让他去断开 */
const CUT = "断开微信？之后想再接要重新扫码，同一个微信反复扫码，微信可能几天都不送消息。只想先停一停的话，关掉左边的开关就行。";
const UNBIND = "已断开，提醒不再发到微信。微信里的「微信 ClawBot」不会自己消失：要彻底解除，在微信里打开「我 → 设置 → 插件 → 微信 ClawBot」，点解除绑定。";

export function ChannelList({ settings, ops, onConnect, system, now }: {
  settings: NotifyOverview["settings"];
  ops: ChannelOps;
  onConnect: (kind: ChannelKind) => void;
  /** 群机器人以外、只在通知设置页里摆的一行（系统通知） */
  system?: ReactNode;
  now?: Date;
}) {
  const [note, setNote] = useState<Record<string, string>>({});
  const say = (key: string, text: string) => setNote((x) => ({ ...x, [key]: text }));
  // 群机器人平台拒收时回的是错误码：认得出来的换成一句能照着做的话
  const test = async (channel: string, where: string, kind?: WebhookKind) => {
    say(channel, "发送中…");
    const r = await ops.test(channel);
    say(channel, r.ok ? `发出去了，去${where}看一眼。` : `没发到：${(kind && r.error && hookErrorHint(kind, r.error)) || r.error || "原因不明"}`);
  };
  const w = settings.wechat, wxOn = w?.enabled !== false;
  const have = new Set(settings.webhooks.map((h) => h.kind));
  const rest = CHANNELS.filter((c) => (c.kind === "wechat" ? !w : !have.has(c.kind)));
  const more = CHANNELS.filter((c) => c.kind !== "wechat" && have.has(c.kind));
  const line = w ? wechatLine(w, now) : null;
  const sent = w ? lastSent(w, now) : null;
  return <div className="nc-list">
    <div className="nc-row">
      <div><p className="nc-name">站内消息</p><p className="nc-line" data-tone="muted">每条提醒都会放进「提醒」页的收件箱，不用设置。</p></div>
    </div>
    {system}
    {w && line && <div className="nc-row">
      <div>
        <p className="nc-name">微信<span>微信 ClawBot</span></p>
        <p className="nc-line" data-tone={line.attention ? "warn" : undefined}>{line.text}</p>
        {sent && wxOn && !line.attention && <p className="nc-line" data-tone={sent.failed ? "warn" : "muted"}>{sent.text}</p>}
      </div>
      <div className="nc-acts">
        {w.state === "waiting" ? <Button size="sm" onClick={() => onConnect("wechat")} disabled={ops.busy}>接着做</Button>
          : w.state === "broken" ? <Button size="sm" onClick={() => onConnect("wechat")} disabled={ops.busy}>重新扫码</Button>
          : <>
            <Switch on={wxOn} disabled={ops.busy} label={`${wxOn ? "停用" : "启用"}微信`} onChange={(v) => void ops.act("wechat/update", { enabled: v })} />
            <Button size="sm" variant="ghost" onClick={() => void test("wechat", "微信")} disabled={ops.busy || w.state !== "active"}>发一条测试</Button>
          </>}
        <Button size="sm" variant="ghost" disabled={ops.busy}
          onClick={async () => { if (confirm(CUT) && await ops.act("wechat/remove", {})) say("off", UNBIND); }}>断开</Button>
      </div>
      {note.wechat && <p role="status" className="nc-note">{note.wechat}</p>}
    </div>}
    {!w && note.off && <p role="status" className="nc-note nc-row">{note.off}</p>}
    {settings.webhooks.map((h) => {
      const name = h.label || `${h.kind_label}群`;
      const last = lastSent(h, now);
      return <div key={h.id} className="nc-row">
        <div>
          <p className="nc-name">{name}<span className="font-mono">{h.url}</span>{h.signed && <span>带签名</span>}</p>
          <p className="nc-line" data-tone={h.enabled && last?.failed ? "warn" : "muted"}>
            {!h.enabled ? "已停用，不往这里发。" : last ? last.text : "接上了，还没发过提醒。"}
          </p>
        </div>
        <div className="nc-acts">
          <Switch on={h.enabled} disabled={ops.busy} label={`${h.enabled ? "停用" : "启用"}${name}`} onChange={(v) => void ops.act("webhooks/update", { id: h.id, enabled: v })} />
          <Button size="sm" variant="ghost" onClick={() => void test(h.id, "群里", h.kind)} disabled={ops.busy}>发一条测试</Button>
          <IconButton label={`删除${name}`} icon={<Trash2 />} disabled={ops.busy}
            onClick={() => { if (confirm(`删除「${name}」？之后提醒不再发到这个群。`)) void ops.act("webhooks/remove", { id: h.id }); }} />
        </div>
        {note[h.id] && <p role="status" className="nc-note">{note[h.id]}</p>}
      </div>;
    })}
    {rest.map((c) => <div key={c.kind} className="nc-row">
      <div>
        <p className="nc-name">{c.label}<span>还没接</span></p>
        <p className="nc-line">{c.pitch}</p>
        <p className="nc-line" data-tone="muted">{c.limit}</p>
      </div>
      <div className="nc-acts"><Button size="sm" onClick={() => onConnect(c.kind)} disabled={ops.busy}>{c.kind === "wechat" ? "扫码接上" : "接上"}</Button></div>
    </div>)}
    {more.length > 0 && <p className="nc-more">再接一个：{more.map((c) => <Button key={c.kind} variant="link" onClick={() => onConnect(c.kind)} disabled={ops.busy}>{c.label}</Button>)}</p>}
  </div>;
}

/**
 * 对话框挂到工作区外壳这一层，不留在页面里：那一小句放在各页的工具栏里，有的页面给自己范围里的段落、按钮定了字号和颜色
 * （专属盯盘的 .pw-shell 就是），就地渲染的话对话框里的字会跟着变小变灰、警告色也盖掉。
 * 挂在外壳里而不是 body 上：外壳重定了一组主题色，挂在它里面才和设置页里那张表一个颜色。
 */
const outside = (node: ReactNode) => (typeof document === "undefined" ? node : createPortal(node, document.querySelector(".workspace-shell") ?? document.body));

/** 打开着的是哪一个：去处的列表，或者某一种的接入步骤 */
export type ChannelOpen = "list" | ChannelKind | null;

/**
 * 各页上的一小句，点开是去处的列表。没读到设置时不画。
 * 页面上还有 ChannelHint 时，开着哪一个由页面拿着（open / onOpen），两处开的是同一个对话框。
 */
export function ChannelChip({ className, open: given, onOpen, preview }: {
  className?: string;
  open?: ChannelOpen;
  onOpen?: (next: ChannelOpen) => void;
  preview?: NotifyOverview["settings"];
}) {
  const live = useChannels();
  const settings = preview ?? live.settings;
  const [own, setOwn] = useState<ChannelOpen>(null);
  const open = given === undefined ? own : given;
  const setOpen = onOpen ?? setOwn;
  if (!settings) return null;
  const brief = channelBrief(settings);
  return <>
    <Tooltip label={brief.state === "none" ? "不在电脑前也收得到" : "提醒发到哪"} hint={brief.detail || undefined}>
      <button type="button" className={cn("nc-chip", className)} data-state={brief.state} onClick={() => setOpen("list")}>
        {brief.state === "attention" ? <CircleAlert aria-hidden="true" /> : <Send aria-hidden="true" />}{brief.text}
      </button>
    </Tooltip>
    {open === "list" && outside(<ChannelDialog settings={settings} onConnect={setOpen} onClose={() => setOpen(null)} />)}
    {open && open !== "list" && outside(<ConnectChannel start={open} onBack={() => setOpen("list")} onClose={() => setOpen(null)} />)}
  </>;
}

function ChannelDialog({ settings, onConnect, onClose }: { settings: NotifyOverview["settings"]; onConnect: (kind: ChannelKind) => void; onClose: () => void }) {
  const ops = useChannelOps();
  const box = useDialogFocus("list");
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !isImeComposing(e)) close.current(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return <Dialog ref={box} title="提醒发到哪" label="提醒发到哪" width={540} onClose={onClose}>
    <p className="mb-1">条件满足、定时提醒到点时，除了站内消息，再发一份到你接上的地方。关掉网页也照发，本程序要开着。</p>
    <ChannelList settings={settings} ops={ops} onConnect={onConnect} />
    {ops.error && <p role="alert" className="mt-2 text-caption alert-error">{ops.error}</p>}
  </Dialog>;
}

/** 接在一句话后面的半句。接过任何一处（哪怕停用着）就是知道有这回事了，不再说 */
export function ChannelHint({ onOpen, preview }: { onOpen: () => void; preview?: NotifyOverview["settings"] }) {
  const live = useChannels();
  const settings = preview ?? live.settings;
  if (!settings || settings.wechat || settings.webhooks.length > 0) return null;
  return <span>想在手机上也收到，可以<button type="button" className="nc-hint" onClick={onOpen}>接到微信、飞书群、企业微信群或钉钉群</button>。</span>;
}

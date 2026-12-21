/**
 * 设置页的分块（展示组件，数据由 pages/Settings.tsx 传进来，单测直接渲染）。
 *
 * 设置按用户会问的四件事分：AI 大脑（接哪个大脑）、数据与更新、手机与远程、隐私与备份；另有通知、关于。
 * 顶上一条状态灯回答「现在能不能用」：AI 大脑、本机服务、访问方式。
 */
import { Link } from "react-router-dom";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export const SETTINGS_TABS = [
  ["ai", "AI 大脑"],
  ["data", "数据与更新"],
  ["remote", "手机与远程"],
  ["privacy", "隐私与备份"],
  ["notifications", "通知"],
  ["about", "关于"],
] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number][0];

/** 地址里的分区：?setup= 一律进 AI 大脑；认不出的也进 AI 大脑 */
export function settingsTabOf(params: URLSearchParams): SettingsTab {
  if (params.has("setup")) return "ai";
  const s = params.get("section");
  return SETTINGS_TABS.some(([id]) => id === s) ? s as SettingsTab : "ai";
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
/** 页面是不是从本机地址打开的（远程模式下手机、别的电脑走公网地址） */
export const isLocalHost = (hostname: string) => LOOPBACK.has(hostname) || hostname.endsWith(".localhost");

type Tone = "ok" | "warn" | "off";
export interface StatusLight { label: string; value: string; tone: Tone; to?: string }

const DOT: Record<Tone, string> = { ok: "--live", warn: "--warn", off: "--offline" };

/** 设置页顶上的三盏状态灯 */
export function SettingsStatus({ lights }: { lights: StatusLight[] }) {
  return <dl aria-label="接入状态" className="panel mb-4 grid grid-cols-1 divide-y divide-line sm:grid-cols-3 sm:divide-x sm:divide-y-0">
    {lights.map(l => {
      const body = <>
        <dt className="text-micro text-3">{l.label}</dt>
        <dd className="mt-0.5 flex min-w-0 items-center gap-1.5 text-body text-1">
          <span className="status-dot shrink-0" style={{ background: `hsl(var(${DOT[l.tone]}))` }} aria-hidden="true" />
          <span className="truncate">{l.value}</span>
        </dd>
      </>;
      return l.to
        ? <Link key={l.label} to={l.to} className="block px-3 py-2 hover:bg-layer">{body}</Link>
        : <div key={l.label} className="px-3 py-2">{body}</div>;
    })}
  </dl>;
}

/** 没接 AI 时的起步：三步，主操作是下面的连接表单 */
export function AiStarter() {
  const steps: [string, ReactNode][] = [
    ["选大脑", <>本机装好并登录了 Codex、Claude Code 或 WorkBuddy，选「订阅接入」；只有模型 API key，选「API 接入」。</>],
    ["测试并保存", <>点「测试并保存」，真实对话一次成功才保存；没通过不会覆盖原来的设置。</>],
    ["回到复盘用", <>在盘面、题材、个股页按 ⌘J 打开 AI 侧栏，问的就是你眼前这一页。</>],
  ];
  return <section aria-label="先连接 AI" className="panel mb-5 p-4">
    <h2 className="text-title font-semibold text-1">先连接 AI</h2>
    <p className="mt-1 text-body text-2">不接也能看盘面、题材和数据；AI 解读、复盘、研究和回测要先接一个大脑。</p>
    <ol className="mt-3 grid gap-3 sm:grid-cols-3">
      {steps.map(([title, text], i) => <li key={title} className="flex gap-2.5">
        <span className="num grid h-5 w-5 shrink-0 place-items-center rounded-xs border border-line-strong text-micro text-2" aria-hidden="true">{i + 1}</span>
        <div className="min-w-0"><p className="text-body font-medium text-1">{title}</p><p className="mt-0.5 text-caption leading-5 text-3">{text}</p></div>
      </li>)}
    </ol>
    <a href="#ai-connect" className="mt-4 inline-flex h-8 items-center rounded bg-selected px-3 text-body font-medium text-1 ring-1 ring-accent/50 hover:bg-layer">开始连接</a>
  </section>;
}

function Section({ title, children, label }: { title: string; children: ReactNode; label?: string }) {
  return <section aria-label={label ?? title} className="panel mb-4 p-4">
    <h3 className="mb-2 font-semibold text-1">{title}</h3>
    {children}
  </section>;
}

const CODE = "rounded-xs bg-layer px-1 font-mono text-micro text-1";

/** 手机与远程：说清现在从哪打开的、两种开法、怎么让旧链接失效。页面本身不开端口、不代办授权 */
export function RemoteSettings({ local, host }: { local: boolean; host: string }) {
  return <div>
    <Section title="现在">
      <p className="text-body text-2">{local
        ? <>这一页是从本机地址（{host}）打开的。手机、别的电脑打不开这个地址，要用下面两种办法之一拿到 HTTPS 链接。</>
        : <>这一页是从远程地址（{host}）打开的。远程访问时不能改 WorkBuddy 的安装位置、不能一键授权 WorkBuddy，模型地址只收 https 公网域名；这些要回电脑上改。</>}</p>
      <p className="mt-2 text-caption text-3">手机上打开后，底部「今日」是 <Link to="/companion" className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">今日速览</Link>：按盘前、竞价、盘中、收盘后、休市换内容。localhost 只指向当前设备；电脑上的服务关了，手机就收不到更新。这里不自动开放端口，也不绕过访问口令。</p>
    </Section>
    <Section title="用 WorkBuddy 开手机访问">
      <ol className="list-decimal space-y-1 pl-5 text-body text-2">
        <li>在 WorkBuddy 里说「给我手机访问链接」。它会在这台电脑上开一条临时的 HTTPS 隧道，不需要公网 IP。</li>
        <li>把它返回的完整链接（带 <span className={CODE}>?access=</span>）在手机浏览器打开；第一次打开后口令会从地址栏去掉。</li>
        <li>不用了说「关闭手机穿透」。电脑休眠或隧道退出后链接失效，下次重新要一条。</li>
      </ol>
    </Section>
    <Section title="在自己的云端电脑上跑">
      <p className="text-body text-2">用远程模式启动，把终端打印的「发给使用者的链接」交给本人：</p>
      <pre className="mt-2 overflow-x-auto rounded bg-layer p-2 font-mono text-micro text-1">scripts/start --remote --no-open --public-url https://你的公网地址</pre>
      <p className="mt-2 text-caption leading-5 text-3">只用 https 地址（页面里会填 API key）。让所有已登录设备下线：<span className={CODE}>node orchestrator/src/access_sessions.ts revoke</span>；换一条新链接：停掉服务后 <span className={CODE}>scripts/start --remote --rotate-access</span>。云端没有你的订阅登录，大脑选模型 API。</p>
    </Section>
    <p className="text-caption leading-5 text-3">拿到链接的人能用这台电脑上的全部功能，只发给自己；不要贴进群聊、截图或公开日志。</p>
  </div>;
}

/** 隐私与备份：隐私模式开关、什么永远不进 AI、key 存在哪；备份卡片由页面放在后面 */
export function PrivacySettings({ privacyOn, onTogglePrivacy, children }: { privacyOn: boolean; onTogglePrivacy: () => void; children?: ReactNode }) {
  return <div>
    <Section title="隐私模式">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="min-w-0 flex-1 text-body text-2">录屏、截图前打开：金额、股数和自己写的价位显示成 ••••，权益曲线不画，百分比照常。只遮屏幕，不影响计算。快捷键 <kbd className="rounded-xs border border-line-strong px-1 font-sans text-micro text-1">.</kbd></p>
        <button type="button" role="switch" aria-checked={privacyOn} onClick={onTogglePrivacy}
          className={cn("h-8 shrink-0 rounded border px-3 text-body", privacyOn ? "border-accent bg-selected text-1" : "border-line-strong text-2 hover:bg-layer")}>
          {privacyOn ? "已打开" : "已关闭"}
        </button>
      </div>
    </Section>
    <Section title="什么不会交给 AI">
      <ul className="list-disc space-y-1 pl-5 text-body text-2">
        <li>成交、持仓、成本、盈亏和交易记录只留在这台电脑，AI 读不到；持仓页只告诉 AI「这页是持仓」。</li>
        <li>唯一的例外是你自己点的「从截图或表格识别」：选中的文件交给当前 AI 识别，你核对后手动保存。</li>
        <li>自选、笔记、论点、提醒条件和复盘可以给 AI。</li>
      </ul>
    </Section>
    <Section title="密钥和登录存在哪">
      <ul className="list-disc space-y-1 pl-5 text-body text-2">
        <li>页面里填的 API key 只存在这个浏览器（localStorage），提问时经本机服务转给你选的模型服务商，不写进配置、日志或仓库。</li>
        <li>Codex、Claude Code、WorkBuddy 用你自己在终端或官方界面里的登录，本产品不读取、不保存它们的凭据。</li>
        <li>共享电脑用完，到「AI 大脑」点「清除」。</li>
      </ul>
    </Section>
    {children}
  </div>;
}

import { useQuery } from "@tanstack/react-query";
import { queryKeys } from "@/lib/query/keys";
import { Check, Cpu, Database, ExternalLink, KeyRound, LoaderCircle, MessageCircle, RefreshCw, ShieldCheck, SquareTerminal, Terminal, Trash2, Wrench, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Inbox } from "./Inbox";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { WorkBuddySetup } from "@/components/WorkBuddySetup";
import { PageHeader } from "@/components/ui/PageHeader";
import { Tabs } from "@/components/ui/Tabs";
import { useAiPage } from "../../../core/ai/pageContext";
import { GlassCard } from "@/components/ui/GlassCard";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { backend, friendlyAgentError, type LocalAgentStatus, type ProductInfo } from "@/lib/backend";
import { agentBadge, CodeBuddyHelp } from "@/components/ui/CodeBuddyAccessHelp";
import { WorkBuddyAuthorize } from "@/components/ui/WorkBuddyAuthorize";
import { API_MODELS, PROVIDER_BASE, SUBSCRIPTION_MODELS, apiPresetForSaved, isCliProvider, modelNameForPreset, providerOfModel, type ProviderId } from "@/lib/ai-models";
import { clearLlm, loadUserLlm, saveLlm } from "@/lib/llm";
import { LLM_KEY } from "@/lib/llmStore";
import { testAndSaveAi } from "@/lib/aiConnection";
import { useAiRuntime } from "@/hooks/useAiRuntime";
import { UpdateSettingsCard } from "@/components/UpdateSettingsCard";
import { SecContactCard } from "@/components/SecContactCard";
import { VaImportCard } from "@/components/VaImportCard";
import { PreferenceBackup } from "@/components/PreferenceBackup";
import { MonitorStatus } from "@/components/MonitorStatus";
import { AiStarter, PrivacySettings, RemoteSettings, SETTINGS_TABS, SettingsStatus, isLocalHost, settingsTabOf, type StatusLight } from "@/components/SettingsPanels";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { aiSourceName } from "@/lib/aiConnection";
import { API_PORT, PRODUCT_NAME, PRODUCT_TAGLINE, REPO_URL } from "@/lib/brand";
import { isImeComposing } from "../../../core/lib/hotkeys";
import { fieldClass } from "../components/ui/Field";
import { ContactAuthorButton } from "../components/ui/ContactAuthor";

/**
 * 「接入 AI」—— Agent 运行时是产品的一部分；用户只在这里选择模型、填自己的 key。
 *
 * 🔴 口径与开源版 Vibe-Research 对齐（那一份经过真实用户验证）：
 *    配置**只存本地 localStorage**，随请求发给**本机**后端，后端拼进临时 env 交给引擎。
 *    **配置文件 / 日志 / 账本一个字节都碰不到。**
 *
 * ⚠️ 上一版这页是**只读**的，理由是"密钥只从环境变量读"。那在终端里启动没问题，
 *    但浏览器 UI 里没有可操作的接入入口。现在浏览器产品只认用户明确保存的配置，
 *    不会在未选择时回落到后端默认模型。
 *
 * 🔴 **订阅档免 key**：用这台机器上用户自己装好、登录好的 Codex / Claude Code / WorkBuddy，一个字都不用填；
 *    登录发生在各自的 CLI 里，本页不代办登录、不读取也不保存它们的凭据。
 */

function Row({ k, v, mono }: { k: string; v: React.ReactNode; mono?: boolean }) {
  return (
    <div className="flex items-baseline gap-3 border-b border-border/40 py-2 text-sm last:border-0">
      <span className="w-24 shrink-0 text-muted-foreground">{k}</span>
      <span className={mono ? "min-w-0 flex-1 break-all num text-xs" : "min-w-0 flex-1 break-all"}>{v}</span>
    </div>
  );
}

const INPUT = fieldClass("md", { block: true });

function runtimeLabel(provider?: string): string {
  if (provider === "cli-codex") return "Codex Agent";
  if (provider === "cli-claude") return "Claude Code Agent";
  if (provider === "cli-codebuddy") return "WorkBuddy / CodeBuddy Agent";
  return "模型 API · 产品内置工具循环";
}

const VERIFICATION_TEXT: Record<string, string> = {
  verified: "已用真实 key 实测可用", unsupported: "实测不可用", untested: "有模板，还没用真实 key 实测",
};

/**
 * #50:WorkBuddy 装在自动检测找不到的盘或文件夹时,在这里填安装位置。
 * 保存在本机后台(数据目录里),对话、六阶段研究与体检都按它找;只认 WorkBuddy / CodeBuddy 的程序。
 */
function WorkBuddyLocation({ status, onSave }: { status: LocalAgentStatus | undefined; onSave: (path: string | null) => Promise<void> }) {
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const custom = status?.custom_path === true;
  // 存着位置但程序已被移走 / 卸载:custom 为 false,也要能清除,否则这条失效记录永远清不掉
  const saved = status?.saved_path === true;
  if (!status || (status.status !== "not_installed" && status.status !== "probe_failed" && !custom && !saved)) return null;
  const submit = async (path: string | null) => {
    setBusy(true); setError("");
    try {
      await onSave(path);
      setValue("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally { setBusy(false); }
  };
  return (
    <div className="space-y-2 rounded bg-layer p-3 text-caption leading-relaxed text-2">
      {custom || saved ? (
        <div className="flex flex-wrap items-center gap-2">
          <span>{custom ? "正在使用你指定的 WorkBuddy 位置。" : "你之前指定的 WorkBuddy 位置现在找不到程序了（可能已移动或卸载）。"}</span>
          <button onClick={() => void submit(null)} disabled={busy}
            className="rounded-md px-2 py-1 text-xs text-1 ring-1 ring-primary/30 hover:bg-layer disabled:cursor-wait disabled:opacity-60">
            恢复自动检测
          </button>
        </div>
      ) : (
        <p>
          WorkBuddy 装在别的盘或文件夹？把它的<b className="text-foreground">安装文件夹</b>填在这里。
          不知道在哪：右键桌面上的 WorkBuddy 图标，选「打开文件所在的位置」，复制地址栏里的路径。
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <input value={value} onChange={(e) => { setValue(e.target.value); setError(""); }}
          onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e) && value.trim() && !busy) void submit(value); }}
          placeholder={"例如 D:\\Program Files\\WorkBuddy"} aria-label="WorkBuddy 安装位置"
          className={`${INPUT} min-w-0 flex-1 font-mono text-xs`} />
        <button onClick={() => void submit(value)} disabled={busy || !value.trim()}
          className="inline-flex items-center gap-1.5 rounded-lg bg-selected px-3 py-2 text-xs font-medium text-1 ring-1 ring-primary/30 hover:bg-layer disabled:cursor-not-allowed disabled:opacity-60">
          {busy && <LoaderCircle className="h-3.5 w-3.5 animate-spin" />}
          {busy ? "正在检测…" : custom || saved ? "换成这个位置" : "保存并检测"}
        </button>
      </div>
      {error && <p className="text-destructive err-icon">{error}</p>}
    </div>
  );
}

/** 保存 / 清除 / 提示 —— 两档共用，分开写迟早只改一边 */
function ActionRow(
  { onSave, onCancel, configured, onForget, msg, msgErr, busy }:
  { onSave: () => void | Promise<void>; onCancel: () => void; configured: boolean; onForget: () => void; msg: string; msgErr: string; busy: boolean },
) {
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      <button onClick={onSave} disabled={busy}
        className="inline-flex items-center gap-1.5 rounded-lg bg-selected px-4 py-2 text-sm font-medium text-1 ring-1 ring-primary/30 hover:bg-layer disabled:cursor-wait disabled:opacity-60">
        {busy && <LoaderCircle className="h-4 w-4 animate-spin" />}
        {busy ? "正在实测连接…" : "测试并保存"}
      </button>
      {busy && <button type="button" onClick={onCancel} className="rounded-lg px-3 py-2 text-sm text-muted-foreground hover:text-foreground">取消测试</button>}
      {configured && (
        <button onClick={onForget} disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm text-muted-foreground hover:text-destructive">
          <Trash2 className="h-4 w-4" /> 清除
        </button>
      )}
      {msg && <span role="status" className="text-xs text-1">{msg}</span>}
      {msgErr && <span role="alert" className="text-xs text-destructive">{msgErr}</span>}
    </div>
  );
}

export function Settings() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const section = settingsTabOf(params);
  const runtime = useAiRuntime();
  const privacy = usePrivacyMode();
  // 本机服务连没连上：整页只读一次，AI 大脑分区也用它（不再各取一遍）
  // 走查询层（app）：再进设置页，状态灯直接是上次的，不再从「正在检测」开始
  const product = useQuery({ queryKey: queryKeys.app.any("product"), queryFn: () => backend.product(), staleTime: 5 * 60_000, retry: false });
  const info: ProductInfo | null = product.data ?? null;
  const infoErr = product.isError && !product.data ? (product.error instanceof Error ? product.error.message : String(product.error)) : "";
  const host = typeof window === "undefined" ? "127.0.0.1" : window.location.host;
  const local = typeof window === "undefined" || isLocalHost(window.location.hostname);
  const lights: StatusLight[] = [
    { label: "AI 大脑", value: runtime.status === "ok" && runtime.config ? aiSourceName(runtime.config.source.provider) : "未接入", tone: runtime.status === "ok" && runtime.config ? "ok" : "off", to: "/settings" },
    { label: "本机服务", value: info ? `已连接 · ${info.version}` : infoErr ? "未连接" : "正在检测", tone: info ? "ok" : infoErr ? "warn" : "off", to: "/settings?section=data" },
    { label: "访问方式", value: local ? "本机" : `远程 · ${host}`, tone: local ? "off" : "ok", to: "/settings?section=remote" },
  ];
  return <>
    {/* 分区跟着地址走（?section=），换分区就是换地址：前进后退、书签都对得上 */}
    <Tabs variant="nav" label="设置分类" className="mb-3" value={section} options={SETTINGS_TABS.map(([key, label]) => ({ key, label }))}
      onChange={(id) => navigate(id === "ai" ? "/settings" : "/settings?section=" + id)} />
    {section !== "about" && section !== "notifications" && <SettingsStatus lights={lights} />}
    {section === "notifications" ? <Inbox settings />
      : section === "data" ? <DataSettings />
      : section === "remote" ? <><PageHeader title="手机与远程" description="在手机或别的电脑上打开这台电脑的工作台。" /><RemoteSettings local={local} host={host} /></>
      : section === "privacy" ? <><PageHeader title="隐私与备份" description="录屏遮挡、哪些东西永远不交给 AI、设置备份。" /><PrivacySettings privacyOn={privacy.on} onTogglePrivacy={privacy.toggle}><PreferenceBackup /></PrivacySettings></>
      : section === "about" ? <AboutSettings />
      : <AiSettings info={info} err={infoErr} />}
  </>;
}

function AiSettings({ info, err }: { info: ProductInfo | null; err: string }) {
  const [setupParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const setupWorkBuddy = setupParams.get("setup") === "workbuddy";
  const runtime = useAiRuntime();
  const [agents, setAgents] = useState<LocalAgentStatus[]>([]);
  const [agentErr, setAgentErr] = useState("");
  const existing = loadUserLlm();
  const existingIsCli = existing ? isCliProvider(existing.provider) : false;

  const [mode, setMode] = useState<"subscription" | "api">(existing && !existingIsCli ? "api" : "subscription");
  const existingCliId = existing && existingIsCli && SUBSCRIPTION_MODELS.some((x) => x.id === existing.model)
    ? existing.model : (SUBSCRIPTION_MODELS[0]?.id ?? "");
  const [cliId, setCliId] = useState(setupWorkBuddy ? "codebuddy" : existingCliId);
  const first = API_MODELS[0]!;   // 清单是编译期常量,非空
  const [apiId, setApiId] = useState(apiPresetForSaved(existing));
  const [baseURL, setBaseURL] = useState(existing && !existingIsCli ? existing.baseURL : (PROVIDER_BASE[first.provider] ?? ""));
  const [modelName, setModelName] = useState(existing && !existingIsCli ? existing.model : first.id);
  const [apiKey, setApiKey] = useState(existing && !existingIsCli ? existing.apiKey : "");
  const [configured, setConfigured] = useState(Boolean(existing));
  const [msg, setMsg] = useState("");
  const [msgErr, setMsgErr] = useState("");
  const [testing, setTesting] = useState(false);
  const testController = useRef<AbortController | null>(null);
  useEffect(() => () => { const controller = testController.current; testController.current = null; controller?.abort(); }, []);
  const cancelTest = () => { testController.current?.abort(); };
  const [rechecking, setRechecking] = useState(false);
  const refreshTail = useRef<Promise<void>>(Promise.resolve());

  const refreshAgents = useCallback((): Promise<void> => {
    // 初次检测、「重新检测」、保存 WorkBuddy 位置全部排进同一条队列；任何旧请求都不能晚回来覆盖新状态。
    const run = refreshTail.current.catch(() => { /* 上一轮失败不阻塞下一轮 */ }).then(async () => {
      try {
        setAgents(await backend.localAgents());
        setAgentErr("");
      } catch (e) {
        setAgents([]);
        setAgentErr(e instanceof Error ? e.message : String(e));
      }
    });
    refreshTail.current = run;
    return run;
  }, []);

  useEffect(() => { void refreshAgents(); }, [refreshAgents]);

  const agentOf = (provider: ProviderId) => agents.find((x) => x.provider === provider);

  const saveCodeBuddyPath = (path: string | null): Promise<void> => {
    // 排进检测队列:先发出的检测不能晚回来,把刚保存的结果盖掉
    const run = refreshTail.current.catch(() => { /* 上一轮失败不阻塞这一轮 */ }).then(async () => {
      const st = await backend.setCodeBuddyPath(path);
      setAgents((xs) => xs.some((x) => x.provider === st.provider) ? xs.map((x) => x.provider === st.provider ? st : x) : [...xs, st]);
      setAgentErr("");
    });
    refreshTail.current = run;
    return run;
  };

  /**
   * 这一家模板的**实测状态**（由后端下发，前端不写死一份）。
   * 🔴 "目录里有这份模板" ≠ "实测过"：按文件存在来标会在界面上造出**假的「已实测」**。
   */
  const verificationOf = (pv: ProviderId): string => info?.provider_templates?.[pv] ?? "";
  const tag = (pv: ProviderId): string => {
    const st = verificationOf(pv);
    if (!st) return "";
    if (st === "verified") return "（已实测）";
    if (st === "unsupported") return "（实测不可用）";
    if (st === "untested") return "（有模板·未实测）";
    return "（模板读不了）";
  };
  const pickApi = (id: string) => {
    const m = API_MODELS.find((x) => x.id === id);
    if (!m) return;
    setApiId(id); setModelName(modelNameForPreset(id)); setBaseURL(PROVIDER_BASE[m.provider] ?? "");
    setMsg(""); setMsgErr("");
  };

  const say = (ok: string) => { setMsg(ok); setMsgErr(""); };
  const oops = (bad: string) => { setMsg(""); setMsgErr(bad); };

  const apiConfig = () => {
    if (!modelName.trim()) return oops("Model 不能空");
    if (!apiKey.trim()) return oops("API Key 不能空");
    const pv = providerOfModel(apiId);
    if (!baseURL.trim() && pv === "openai-compatible") return oops("自填端点必须给出 Base URL");
    if (/[{<][A-Za-z_]/.test(baseURL)) return oops("Base URL 里还有占位符没替换（把 {…} 换成你自己的值）");
    return { provider: pv, baseURL: baseURL.trim(), apiKey: apiKey.trim(), model: modelName.trim() };
  };

  const testAndSaveApi = async () => {
    const cfg = apiConfig();
    if (!cfg) return;
    if (testController.current) return;
    const controller = new AbortController(); testController.current = controller;
    setTesting(true); setMsg(""); setMsgErr("");
    try {
      await testAndSaveAi(cfg, { read: () => localStorage.getItem(LLM_KEY), probe: backend.llmProbe, save: saveLlm }, controller.signal);
      setConfigured(true); say("连接成功。AI 会按问题需要联网搜索、取数和计算。");
    } catch (e) {
      if (testController.current === controller) { if (controller.signal.aborted) say("已取消连接测试，原配置保持不变。"); else oops(friendlyAgentError(e)); }
    } finally { if (testController.current === controller) { testController.current = null; setTesting(false); } }
  };

  const testAndSaveCli = async () => {
    const m = SUBSCRIPTION_MODELS.find((x) => x.id === cliId);
    const detected = m ? agentOf(m.provider) : undefined;
    if (!m || !detected?.available) return oops(detected?.detail ?? (agentErr || "这台机器还没有检测到可用的本地 Agent"));
    const cfg = { provider: m.provider, baseURL: "", apiKey: "", model: m.id };
    if (testController.current) return;
    const controller = new AbortController(); testController.current = controller;
    setTesting(true); setMsg(""); setMsgErr("");
    try {
      await testAndSaveAi(cfg, { read: () => localStorage.getItem(LLM_KEY), probe: backend.llmProbe, save: saveLlm }, controller.signal);
      setConfigured(true); say(`「${m.name}」连接成功。AI 会按问题需要联网搜索、取数和计算。`);
    } catch (e) { if (testController.current === controller) { if (controller.signal.aborted) say("已取消连接测试，原配置保持不变。"); else oops(friendlyAgentError(e)); } }
    finally { if (testController.current === controller) { testController.current = null; setTesting(false); } }
  };

  /** 用户在终端里装好 / 登录好 CLI 之后回到这页:重新检测,不用刷新页面 */
  const recheck = async () => {
    setRechecking(true);
    try { await refreshAgents(); } finally { setRechecking(false); }
  };

  const forget = () => {
    // 🔴 清不掉要说出来：吞掉异常的话界面写"已清除"、旧 key 还在，下一次提问照样发出去
    try {
      clearLlm();
      setApiKey(""); setConfigured(false); say("已清除。再次使用 AI 功能前需要重新连接。");
    } catch (e) { oops(e instanceof Error ? e.message : String(e)); }
  };

  useAiPage({
    key: "settings",
    title: "接入 AI",
    // 🔴 **只放模型的名字，绝不放 key**。这段 context 会随提问发出去 ——
    //    把密钥拼进来等于用户在这一页填的东西被原样送进对话历史。
    context:
      (configured
        ? `用户自己配的模型：${mode === "subscription" ? cliId : modelName}（provider ${mode === "subscription" ? providerOfModel(cliId) : providerOfModel(apiId)}）。`
        : "用户还没连接 AI。") +
      (info
        ? (info.provider.profile
          ? `后台默认 AI 来源：${info.provider.label ?? info.provider.profile}（${info.provider.kind === "local_agent" ? "本机订阅 Agent" : "模型 API"}）` +
            (info.provider.kind === "api" ? `｜密钥变量 ${info.provider.env_key ?? "—"} ${info.provider.key_present ? "已设置" : "未设置"}` : "")
          : "后台没有配置默认 AI 来源") +
          `｜默认模型 ${String(info.defaults.model ?? "—")}｜产品版本 ${info.version}`
        : "还没读到后端配置。"),
    suggestions: ["Agent 运行时和模型有什么区别", "我现在用的是哪个模型", "我的 key 会被发到哪里"],
  });

  const runtimeState = info
    ? { label: "✓ 本地 API 已连接", cls: "border-line-strong text-2" }
    : err
      ? { label: "本地 API 未连接", cls: "alert-error" }
      : { label: "正在检测", cls: "border-border bg-muted/40 text-muted-foreground" };
  const selectedRuntime = !configured
    ? "等待连接 AI"
    : runtimeLabel(runtime.config?.source.provider);
  const selectedProvider = runtime.config?.source.provider ?? "";
  const localSubscriptionRuntime = configured && ["cli-codex", "cli-claude", "cli-codebuddy"].includes(selectedProvider);
  const localRuntimeName = selectedProvider === "cli-codebuddy" ? "WorkBuddy / CodeBuddy" : selectedProvider === "cli-codex" ? "Codex" : "Claude Code";
  const runtimeFeatures = localSubscriptionRuntime
    ? [
        { icon: Terminal, title: "本地对话", text: `使用 ${localRuntimeName} 登录账号` },
        { icon: Wrench, title: "受控工具", text: "六阶段只开放产品 MCP" },
        { icon: Database, title: "完整研究", text: "A 股、港股、美股六阶段流程" },
        { icon: ShieldCheck, title: "证据纪律", text: "产物经过校验与红线" },
      ]
    : [
        { icon: Terminal, title: "本地任务", text: "任务状态留在本机" },
        { icon: Wrench, title: "工具调用", text: "自动调用数据与计算" },
        { icon: Database, title: "长期上下文", text: "可以继续追问和迭代" },
        { icon: ShieldCheck, title: "证据纪律", text: "结果经过校验与红线" },
      ];

  return (
    <div>
      {setupWorkBuddy && <WorkBuddySetup onDone={(message) => {
        setConfigured(true);
        if (setupParams.get("next") === "workbench") {
          navigate("/", { replace: true });
          return;
        }
        say(message);
        const params = new URLSearchParams(location.search);
        params.delete("setup");
        navigate({ pathname: location.pathname, search: params.toString(), hash: location.hash }, { replace: true, state: location.state });
      }} />}
      <PageHeader
        title="接入 AI"
        subtitle="模型与连接" description="连接订阅或 API 后就能用：AI 会按问题需要联网搜索、取数和计算，也能跑六阶段研究、多空辩论和回测。"
      />

      {!configured && <AiStarter />}

      {err && (
        <GlassCard className="mb-4">
          <p className="text-sm text-destructive err-icon">读不到后端配置：{err}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            先把编排器 API 起起来：<span className="font-mono">node orchestrator/src/api.ts --port {API_PORT}</span>
          </p>
        </GlassCard>
      )}

      {/* 第一张卡只解决“AI 从哪里来”。 */}
      <div id="ai-connect" className="mb-3 flex scroll-mt-4 flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-title font-semibold">一、连接 AI</h2>
        </div>
        <span className="text-caption text-3">订阅登录或自带 API key</span>
      </div>
      <div className="mb-4 flex items-start gap-2 rounded bg-layer p-3 text-xs text-2">
        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-2" strokeWidth={1.75} />
        <span>
          API key <b className="text-foreground">只保存在这台机器的浏览器里</b>，提问时经<b className="text-foreground">本机</b>后端转给你选定的模型服务商，
          用完即弃 —— 不进入本产品的配置文件、日志、台账或仓库。
          <span className="mt-2 block">AI 联网时，搜索词会发送给搜索服务；网页读取可能经 Jina Reader 转发网址及查询参数。请勿提交含私密令牌或签名凭据的链接。</span>
        </span>
      </div>

      <div className="mb-4 grid grid-cols-2 gap-2">
        <button type="button" disabled={testing} onClick={() => setMode("subscription")} aria-pressed={mode === "subscription"}
          className={`glass p-3 text-left ${mode === "subscription" ? "bg-selected ring-1 ring-accent/60" : "hover:bg-layer"}`}>
          <div className="flex items-center gap-2">
            <SquareTerminal className="h-5 w-5 text-3" />
            <h3 className="font-semibold">订阅接入</h3>
            {mode === "subscription" && <Check className="ml-auto h-4 w-4 text-3" />}
          </div>
          <p className="mt-1 hidden text-xs leading-relaxed text-muted-foreground sm:block">
            自动检测本机已经安装并登录的 Agent，走对应订阅额度，<b className="text-foreground">免 API key</b>。
          </p>
        </button>

        <button type="button" disabled={testing} onClick={() => setMode("api")} aria-pressed={mode === "api"}
          className={`glass p-3 text-left ${mode === "api" ? "bg-selected ring-1 ring-accent/60" : "hover:bg-layer"}`}>
          <div className="flex items-center gap-2">
            <KeyRound className="h-5 w-5 text-3" />
            <h3 className="font-semibold">API 接入</h3>
            {mode === "api" && <Check className="ml-auto h-4 w-4 text-3" />}
          </div>
          <p className="mt-1 hidden text-xs leading-relaxed text-muted-foreground sm:block">
            填自己的 key：DeepSeek / MiMo / 智谱 / Kimi / 通义 / OpenAI / 任意兼容端点。
          </p>
        </button>
      </div>

      <GlassCard className="mb-4">
        {mode === "subscription" ? (
          <div className="space-y-3 text-sm">
            <p className="text-xs leading-relaxed text-muted-foreground">
              状态来自这台机器的实时检测。Codex、Claude Code 与 WorkBuddy / CodeBuddy 都用你自己已经登录好的 CLI 作答，
              <b className="text-foreground">不会悄悄换成别家</b>；登录凭据留在各自的 CLI 里，本产品不读取也不保存。
              Qwen Code 当前需 API key / Coding Plan，DeepSeek CLI 也需 API key，放在右侧 API 接入。
            </p>
            <p className="rounded bg-layer px-3 py-2 text-caption leading-relaxed text-2">
              自动识别 WorkBuddy 内置 CLI；若版本不兼容，Skill 会配置官方 CodeBuddy CLI，必要时打开官方扫码授权。已有可用 CLI 登录可直接复用。
            </p>
            <p className="text-xs leading-relaxed text-muted-foreground alert-warn">
              三家都可运行对话、有界材料任务和六阶段个股研究；研究阶段只开放产品受控的数据工具（MCP）。
            </p>
            {agentErr && <div role="alert" className="flex flex-wrap items-center gap-2 text-xs alert-error">
              <span className="min-w-0 break-words">本机 Agent 状态检测失败：{agentErr}</span>
              <button type="button" disabled={testing || rechecking} className="underline" onClick={recheck}>
                {rechecking ? "正在重新检测…" : "重新检测"}
              </button>
            </div>}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {SUBSCRIPTION_MODELS.map((m) => {
                const on = cliId === m.id;
                const detected = agentOf(m.provider);
                const disabled = testing || !detected?.available;
                const badge = agentBadge(detected, Boolean(agentErr));
                return (
                  <button key={m.id} disabled={disabled} onClick={() => { setCliId(m.id); setMsg(""); setMsgErr(""); }}
                    className={`flex min-w-0 items-center gap-2.5 rounded border px-3 py-2.5 text-left transition-colors ${
                      disabled ? "cursor-not-allowed border-line opacity-55"
                        : on ? "border-accent bg-selected" : "border-line-strong hover:bg-layer"}`}>
                    <Terminal className={`h-4 w-4 shrink-0 ${on ? "text-1" : "text-3"}`} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-medium">
                        {m.name}
                        <span className={`rounded px-1 py-0.5 text-micro ${detected?.available ? "bg-selected text-1" : "bg-muted/60 text-muted-foreground"}`}>{badge}</span>
                        {on && <Check className="h-3.5 w-3.5 text-3" />}
                      </div>
                      <div className="truncate text-micro text-muted-foreground">{m.description}</div>
                      <div className="mt-0.5 truncate text-micro text-muted-foreground" title={detected?.detail}>
                        {detected?.version ?? detected?.detail ?? (agentErr ? "本机状态未取得" : "正在读取本机状态")}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
            {/* WorkBuddy 还没接通时，卡片点不了：把官方授权的入口直接放在卡片下面（远程访问时服务会拒绝并说明原因） */}
            {!agentErr && agentOf("cli-codebuddy") && agentOf("cli-codebuddy")?.status !== "ready" && (
              <div className="rounded border border-line px-3 py-2.5">
                <p className="mb-2 text-xs font-medium text-1">WorkBuddy 还没接通</p>
                <WorkBuddyAuthorize onConnected={async () => {
                  const m = SUBSCRIPTION_MODELS.find((x) => x.provider === "cli-codebuddy")!;
                  await testAndSaveAi({ provider: m.provider, baseURL: "", apiKey: "", model: m.id },
                    { read: () => localStorage.getItem(LLM_KEY), probe: backend.llmProbe, save: saveLlm });
                  setCliId(m.id); setConfigured(true); say(`「${m.name}」连接成功。AI 会按问题需要联网搜索、取数和计算。`);
                  void refreshAgents();
                }} />
              </div>
            )}
            <ActionRow onSave={testAndSaveCli} onCancel={cancelTest} configured={configured} onForget={forget} msg={msg} msgErr={msgErr} busy={testing} />
            <details><summary className="cursor-pointer text-xs text-muted-foreground">安装与检测帮助</summary>
            {(() => {
              const codex = agentOf("cli-codex");
              if (agentErr || codex?.status === "ready") return null;
              // 登录发生在用户自己的终端里(codex login);本页只指路,不代办
              const help = codex?.status === "not_authenticated"
                ? <>{codex.detail}。</>
                : codex?.status === "not_installed"
                  ? <>尚未检测到 Codex CLI：运行 <span className="font-mono">npm install -g @openai/codex</span> 安装 OpenAI 官方 CLI，再在终端运行 <span className="font-mono">codex login</span> 用 ChatGPT 账号登录。</>
                  : codex?.status === "probe_failed"
                    ? <>已检测到 Codex CLI，但状态检测没有通过：{codex.detail}。</>
                    : <>正在检测本机 Codex 状态…</>;
              return (
                <p className="rounded bg-layer px-3 py-2 text-caption leading-relaxed text-2">
                  {help}
                </p>
              );
            })()}
            {(() => {
              const codebuddy = agentOf("cli-codebuddy");
              if (agentErr || codebuddy?.status === "ready") return null;
              return (
                <div className="rounded bg-layer px-3 py-2 text-caption leading-relaxed text-2">
                  <CodeBuddyHelp status={codebuddy} />
                </div>
              );
            })()}
            <fieldset disabled={testing}><WorkBuddyLocation status={agentOf("cli-codebuddy")} onSave={saveCodeBuddyPath} /></fieldset>
            {!agentErr && SUBSCRIPTION_MODELS.some((m) => agentOf(m.provider)?.status !== "ready") && (
              <button type="button" onClick={() => void recheck()} disabled={rechecking || testing}
                className="inline-flex items-center gap-1.5 text-xs text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current disabled:cursor-wait disabled:opacity-60">
                <RefreshCw className={`h-3.5 w-3.5 ${rechecking ? "animate-spin" : ""}`} />
                {rechecking ? "正在重新检测…" : "已在终端装好或登录？重新检测"}
              </button>
            )}
            </details>
          </div>
        ) : (
          <div className="space-y-4 text-sm">
            <div>
              <label htmlFor="ai-model" className="mb-1.5 block text-xs font-medium text-muted-foreground">选择模型</label>
              <select id="ai-model" disabled={testing} value={apiId} onChange={(e) => pickApi(e.target.value)} className={INPUT}>
                {API_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}{tag(m.provider)} —— {m.description}
                  </option>
                ))}
              </select>
              <p className="mt-1.5 text-micro leading-relaxed text-muted-foreground">
                {(() => {
                  const st = verificationOf(providerOfModel(apiId));
                  if (st === "verified") return "产品用真实 key 实测过这一家（对话、工具调用、结构化产出），记录在 providers/ 模板里。";
                  if (st === "unsupported") return "产品实测过这一家的接口，不可用；原因记在 providers/ 模板里。";
                  if (st === "untested") return "产品写好了这一家的模板（官方地址与模型名已核实），但还没用真实 key 跑过 —— 能不能用得你自己试。";
                  if (st) return "这一家的模板文件读不了，请检查 providers/ 里的模板。";
                  return "产品没有这一家的模板，按通用 OpenAI 兼容端点走 —— 端点要支持 Chat Completions 和工具调用（function calling）。";
                })()}
              </p>
            </div>

            <div>
              <label htmlFor="ai-base-url" className="mb-1.5 block text-xs font-medium text-muted-foreground">Base URL</label>
              <input id="ai-base-url" disabled={testing} value={baseURL} onChange={(e) => { setBaseURL(e.target.value); setMsg(""); setMsgErr(""); }}
                placeholder="https://api.deepseek.com" className={`${INPUT} font-mono text-xs`} />
              {/* 百炼系模板留了占位让用户替换 —— 没替换后端会拒，这里先说清楚 */}
              {/[{<][A-Za-z_]/.test(baseURL) && (
                <p className="mt-1 text-micro text-destructive err-icon">把 {"{…}"} 换成你自己的值（百炼控制台里的 WorkspaceId）</p>
              )}
            </div>
            <div>
              <label htmlFor="ai-model-name" className="mb-1.5 block text-xs font-medium text-muted-foreground">Model</label>
              <input id="ai-model-name" disabled={testing} value={modelName} onChange={(e) => { setModelName(e.target.value); setMsg(""); setMsgErr(""); }}
                placeholder="模型名称" className={`${INPUT} font-mono text-xs`} />
            </div>
            <div>
              <label htmlFor="ai-api-key" className="mb-1.5 block text-xs font-medium text-muted-foreground">API Key</label>
              <input id="ai-api-key" disabled={testing} type="password" value={apiKey} onChange={(e) => { setApiKey(e.target.value); setMsg(""); setMsgErr(""); }}
                placeholder="sk-…" className={`${INPUT} font-mono text-xs`} />
              <p className="mt-1.5 text-micro leading-relaxed text-muted-foreground">
                为避免每次重填，key 会保存在当前浏览器的本机配置中；它不是系统钥匙串，也不承诺加密。
                只建议在可信的个人电脑使用，共享电脑用完请点击“忘记配置”。key 不进入仓库、后端配置、日志或研究产物。
              </p>
            </div>
            <ActionRow onSave={testAndSaveApi} onCancel={cancelTest} configured={configured} onForget={forget} msg={msg} msgErr={msgErr} busy={testing} />
          </div>
        )}
      </GlassCard>

      {/* 接入后 AI 能做什么。没有开关：页面上的请求一律可以联网、取数、计算 */}
      <div data-testid="agent-runtime-card">
        <GlassCard className="relative mb-5 overflow-hidden">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="max-w-2xl">
              <div className="mt-1.5 flex items-center gap-2">
                <Cpu className="h-5 w-5 text-3" />
                <h2 className="text-title font-semibold">二、接入后能做什么</h2>
              </div>
              <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                {localSubscriptionRuntime
                  ? `用你的 ${localRuntimeName} 订阅回答，按问题需要联网搜索、取数和计算；研究时只开放产品提供的工具。`
                  : "按问题需要联网搜索、取数和计算（工具调用由产品在本机执行），也能跑多步研究并保留研究任务记录。"}
                当前运行时：<b className="text-foreground">{selectedRuntime}</b>。
              </p>
            </div>
          </div>
          <div className="mt-3 rounded bg-layer px-3 py-2.5 text-caption leading-5 text-2">
            {!configured ? (
              <><b className="text-foreground">等待连接 AI。</b> 连接成功后，对话、研究、辩论和回测都用这一个来源。</>
            ) : localSubscriptionRuntime ? (
              <><b className="text-foreground">当前：{localRuntimeName}。</b> 对话、材料任务、六阶段研究、多空辩论和回测都用它；不会暗中换成别家。</>
            ) : (
              <><b className="text-foreground">当前：模型 API。</b> 按问题需要使用联网和工具，复杂研究可能耗时较长。</>
            )}
          </div>
          <div className="metric-strip mt-3">
            {runtimeFeatures.map(({ icon: Icon, title, text }) => <div key={title} className="metric-strip-cell">
              <div className="flex items-center gap-1.5 text-body font-semibold text-1"><Icon className="h-3.5 w-3.5 text-3" />{title}</div>
              <p className="mt-1 text-caption leading-5 text-3">{text}</p>
            </div>)}
          </div>
          <div className="mt-3 flex justify-end"><span className={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 text-micro font-medium ${runtimeState.cls}`}><span className="h-1.5 w-1.5 rounded bg-current" />{runtimeState.label}</span></div>
        </GlassCard>
      </div>

      {info && (
        <details className="mb-4 border-t border-line pt-3">
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground">高级运行信息</summary>
          <div className="mt-3 space-y-4">
          <GlassCard>
            <div className="mb-3 flex items-center gap-2">
              <Terminal className="h-4 w-4 text-3" />
              <h3 className="font-semibold">后台默认 AI 来源</h3>
              {info.provider.kind === "api" && (
                <span
                  className={`ml-auto inline-flex items-center gap-1 rounded px-2 py-0.5 text-micro ${
                    info.provider.key_present ? "bg-selected text-1" : "bg-error/10 text-error"
                  }`}
                >
                  {info.provider.key_present ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}
                  {info.provider.key_present ? "凭据就绪" : "缺凭据"}
                </span>
              )}
            </div>
            <p className="mb-2 text-xs leading-relaxed text-muted-foreground">
              页面始终用你在上面选的来源；后台默认只给命令行研究和直接调用本机接口的 Agent 用。
            </p>
            {info.provider.profile ? (
              <>
                <Row k="来源" v={info.provider.label ?? info.provider.profile} />
                <Row k="模板" v={info.provider.profile} mono />
                <Row k="类型" v={info.provider.kind === "local_agent" ? "本机订阅 Agent（用它自己的登录）" : "模型 API（Chat Completions）"} />
                {info.provider.kind === "api" && (
                  <>
                    <Row k="端点" v={info.provider.base_url ?? "—"} mono />
                    <Row k="实测" v={VERIFICATION_TEXT[info.provider.verification ?? ""] ?? "—"} />
                    <Row
                      k="密钥来自"
                      v={
                        <span className="inline-flex items-center gap-1.5">
                          {/* 🔴 只说"设没设",不说"是什么" */}
                          <span className="font-mono text-xs">${info.provider.env_key ?? "—"}</span>
                          <span className="text-muted-foreground">{info.provider.key_present ? "· 已设置" : "· 未设置"}</span>
                        </span>
                      }
                    />
                  </>
                )}
                <Row k="默认模型" v={String(info.defaults.model ?? "(未指定)")} />
              </>
            ) : (
              <p className="text-sm text-muted-foreground">没有配置。</p>
            )}
            {info.config_error && <p className="mt-2 text-xs text-destructive err-icon">{info.config_error}</p>}
            {info.ignored_legacy.length > 0 && (
              <p className="mt-2 text-xs text-muted-foreground">
                这些是 v1 的旧配置，v2 已不再使用，可以删掉：<span className="font-mono">{info.ignored_legacy.join("、")}</span>
              </p>
            )}
          </GlassCard>

          <GlassCard>
            <div className="mb-2 flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-3" />
              <h3 className="font-semibold">要改后台默认？</h3>
            </div>
            <ol className="list-decimal space-y-1.5 pl-5 text-sm leading-relaxed text-muted-foreground">
              <li>
                改数据根（见下方）里 <span className="font-mono text-xs">config.json</span> 的{" "}
                <span className="font-mono text-xs">provider.profile</span>，或设环境变量{" "}
                <span className="font-mono text-xs">VRA_PROVIDER</span>：模型 API 填模板名（见{" "}
                <span className="font-mono text-xs">providers/</span> 目录),本机订阅填{" "}
                <span className="font-mono text-xs">cli-claude</span> / <span className="font-mono text-xs">cli-codex</span> /{" "}
                <span className="font-mono text-xs">cli-codebuddy</span>
              </li>
              <li>用模型 API 时，在启动服务的那个终端里 <span className="font-mono text-xs">export</span> 该模板要求的密钥变量</li>
              <li>重启服务；回到这一页看「凭据就绪」</li>
            </ol>
            <p className="mt-2 flex items-start gap-1.5 text-xs text-2">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-2" />
              密钥不要写进配置文件 —— 配置文件会被读进产品，也可能被一起拷走。
            </p>
          </GlassCard>

          <GlassCard>
            <h3 className="mb-2 font-semibold">数据与路径</h3>
            <Row k="产品版本" v={info.version} />
            <Row k="数据根" v={info.paths.data_root} mono />
            <Row k="Python" v={info.paths.python} mono />
            <Row k="配置来源" v={info.sources.join("  ←  ")} mono />
          </GlassCard>
          </div>
        </details>
      )}

      <Disclaimer />
    </div>
  );
}

/** 关于：产品信息与外部链接（原侧栏底部的功能升级、抖音、上游项目、GitHub 收到这里） */
function AboutSettings() {
  const links: { label: string; hint: string; href: string }[] = [
    { label: "功能升级", hint: "短线王完整版", href: "https://duanxianwang.bufengai.com/" },
    { label: "短线王抖音", hint: "视频讲解与更新", href: "https://v.douyin.com/FLHaIDd6gi0/" },
    { label: "上游项目", hint: "PhoenixTree", href: "https://phoenixtree.ai/" },
    { label: "GitHub", hint: "源码与问题反馈", href: REPO_URL },
  ];
  return (<div className="space-y-4">
    <PageHeader title="关于" />
    <section className="panel" aria-label="关于短线王">
      <div className="flex items-center justify-between border-b border-line px-3 py-2.5 text-sm">
        <span className="font-semibold">{PRODUCT_NAME}</span>
        <span className="text-xs text-3">{PRODUCT_TAGLINE}</span>
      </div>
      <ul className="divide-y divide-line">
        <li>
          <ContactAuthorButton className="flex h-10 w-full items-center gap-3 px-3 text-left text-sm hover:bg-layer">
            <span className="text-1">联系作者</span>
            <span className="text-xs text-3">微信扫码</span>
            <MessageCircle className="ml-auto h-3.5 w-3.5 text-3" strokeWidth={1.75} aria-hidden="true" />
          </ContactAuthorButton>
        </li>
        {links.map(l => <li key={l.href}>
          <a href={l.href} target="_blank" rel="noopener noreferrer" aria-label={`${l.label}（新标签页打开）`}
            className="flex h-10 items-center gap-3 px-3 text-sm hover:bg-layer">
            <span className="text-1">{l.label}</span>
            <span className="text-xs text-3">{l.hint}</span>
            <ExternalLink className="ml-auto h-3.5 w-3.5 text-3" strokeWidth={1.75} aria-hidden="true" />
          </a>
        </li>)}
      </ul>
    </section>
  </div>);
}

function DataSettings() {
  return (<div className="space-y-4">
      <PageHeader title="数据与更新" description="后台监测、版本更新、从旧版导入和美股官方数据。" />
      <MonitorStatus /><UpdateSettingsCard /><VaImportCard /><SecContactCard />
    </div>);
}

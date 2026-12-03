import { digestIdentity } from "../lib/digestIdentity";
import { intelReturnLocation, workbenchRestore } from "../lib/workbenchIntel";
import { EventsStatus } from "../components/EventsStatus";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import { RefreshCw, Loader2, ExternalLink, AlertCircle, SquareTerminal, Star } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { noRemoteImages } from "../../../core/ai/noRemoteImages";
import { PageHeader } from "@/components/ui/PageHeader";
import { useAiPage } from "../../../core/ai/pageContext";
import { useArchiveThenRefresh } from "../../../core/data/useArchiveThenRefresh";
import { Panel } from "@/components/ui/Panel";
import { Button } from "@/components/ui/Button";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { SaveNoteButton } from "@/components/ui/SaveNoteButton";
import { api, ApiError, type RadarData, type Industry, type Announcement, type NewsItem, type MacroProbability, type MacroProbItem } from "@/lib/api";
import { displayedHeadlineTranslation, hasChinese, headlineNeedsTranslation, loadHeadlineTranslationCache, saveHeadlineTranslationCache, splitHeadlineBatches } from "@/lib/headlineTranslation";
import { storageGet, storageObject, storageSet } from "@/lib/storage";
import { StockLink } from "@/components/StockLink";
import { Tabs } from "@/components/ui/Tabs";
import { allFailedMessage, gatherWatchFeed } from "@/lib/watchFeed";
import { loadWatch } from "@/lib/watchlist";
import { hasLlm, chatStream, translateHeadlineBatch } from "@/lib/llm";
import { cn } from "@/lib/utils";

/**
 * 地址里的栏目（/intel/:tab）。「公告」和「新闻」是同一件事（自选股最近有什么消息）的两种来源，
 * 页面上合成一个栏目「自选动态」，用筛选 Chip 切；两个地址照旧能用（个股工作台的「公告与资讯」跳 /intel/filings）。
 */
const TABS = [
  { key: "investment-news", label: "赛道资讯", group: "investment-news", desc: "12 个赛道的全球公开资讯，AI 翻译标题、提炼要点" },
  { key: "filings", label: "自选公告", group: "filings", desc: "自选股最近的公告（东财公开披露）" },
  { key: "news", label: "自选新闻", group: "filings", desc: "自选股最近的新闻（公开源）" },
  { key: "events", label: "事件概率", group: "events", desc: "预测市场对宏观事件的公开定价（Polymarket / Kalshi）" },
];
/** 栏目条上的三个栏目（自选公告 / 自选新闻 合成「自选动态」） */
const GROUPS = [
  { key: "investment-news", label: "赛道资讯" },
  { key: "filings", label: "自选动态" },
  { key: "events", label: "事件概率" },
];
const LAST_TAB = "Askill-intel-tab";

interface Digest { loading?: boolean; text?: string; err?: string; needKey?: boolean; sources?: string; generation?: string }
interface TitleTranslation {
  status: "running" | "done" | "partial" | "need-key";
  done: number;
  total: number;
  error?: string;
}

function InvestmentNewsPanel() {
  const [active, setActive] = useState("ai");
  const digestRuns = useRef(new Map<string, number>());
  const [digests, setDigests] = useState<Record<string, Digest>>({});
  const [bulk, setBulk] = useState<{ running: boolean; done: number; total: number }>({ running: false, done: 0, total: 0 });
  const [titleTranslations, setTitleTranslations] = useState<Record<string, TitleTranslation>>({});
  // 浏览器禁用存储时，连读 localStorage 这个属性都会抛错：放进 try，读不到就当没有缓存（审计 C10）
  const translationCache = useRef(loadHeadlineTranslationCache(storageObject()));
  const latestTranslationRun = useRef(new Map<string, string>());
  const attemptedGeneration = useRef(new Set<string>());
  const [, redrawTranslations] = useState(0);

  // 打开先给存档、后台再刷（见 core/data/useArchiveThenRefresh）——
  // 抓一轮资讯要好几十秒，让人对着转圈等是最没必要的那种等待。
  const { data, err, loading, refreshing, staleNote, refresh } =
    useArchiveThenRefresh<RadarData>((r) => (r ? api.radarRefresh() : api.radar()), []);

  const industries: Industry[] = data?.industries || [];
  const cur = industries.find((i) => i.key === active) || industries[0];
  const hasData = !!data?.generated_at;

  /**
   * 原始 investment-news 的 digest.py 是“每个赛道批量翻译”，这里沿用同一粒度。
   * 已有中文 / 本地缓存先用，只把缺的英文标题发给用户选中的模型。
   * 单批失败继续下一批；最终缺几条就照实报几条，原文始终在。
   */
  const translateIndustry = useCallback(async (ind: Industry, generation: string, force = false) => {
    if (!hasLlm()) {
      setTitleTranslations((s) => ({ ...s, [ind.key]: { status: "need-key", done: 0, total: ind.items.length } }));
      return;
    }
    const runId = `${generation}\u0000${force ? Date.now() : "auto"}`;
    latestTranslationRun.current.set(ind.key, runId);
    const isLatest = () => latestTranslationRun.current.get(ind.key) === runId;
    const cache = translationCache.current;
    const completedThisRun = new Set<string>();
    const doneCount = () => ind.items.filter((it) =>
      hasChinese(it.title) || (force ? completedThisRun.has(it.title) : Boolean(it.zh || cache.has(it.title))),
    ).length;
    const unique = new Map<string, { id: string; title: string }>();
    ind.items.forEach((it, i) => {
      if (!headlineNeedsTranslation(it, cache, force) || unique.has(it.title)) return;
      unique.set(it.title, { id: String(i), title: it.title });
    });
    const targets = [...unique.values()];
    if (!targets.length) {
      setTitleTranslations((s) => ({ ...s, [ind.key]: { status: "done", done: ind.items.length, total: ind.items.length } }));
      return;
    }

    setTitleTranslations((s) => ({ ...s, [ind.key]: { status: "running", done: doneCount(), total: ind.items.length } }));
    const errors: string[] = [];
    for (const batch of splitHeadlineBatches(targets)) {
      try {
        const got = await translateHeadlineBatch(batch);
        for (const item of batch) {
          const zh = got.get(item.id);
          if (zh) {
            cache.set(item.title, zh);
            completedThisRun.add(item.title);
          }
        }
        saveHeadlineTranslationCache(cache, storageObject());
        redrawTranslations((n) => n + 1);
      } catch (e) {
        errors.push(e instanceof Error ? e.message : "翻译失败");
      }
      if (isLatest()) {
        setTitleTranslations((s) => ({ ...s, [ind.key]: { status: "running", done: doneCount(), total: ind.items.length } }));
      }
    }
    if (!isLatest()) return;
    const done = doneCount();
    setTitleTranslations((s) => ({
      ...s,
      [ind.key]: done === ind.items.length
        ? { status: "done", done, total: ind.items.length }
        : { status: "partial", done, total: ind.items.length, error: errors[0] ?? "模型漏回了部分标题" },
    }));
  }, []);

  // 先等背景刷新收口，再自动翻译当前赛道；切换赛道时按需翻译。
  // 250ms 延迟让“存档立即显示 → 后台真刷新”有机会先把 refreshing 立起来，避免对旧快照白跑一轮。
  useEffect(() => {
    if (!cur || !hasData || refreshing) return;
    const generation = data?.generated_at ?? "archive";
    const attemptKey = `${cur.key}\u0000${generation}`;
    if (attemptedGeneration.current.has(attemptKey)) return;
    const timer = window.setTimeout(() => {
      attemptedGeneration.current.add(attemptKey);
      void translateIndustry(cur, generation);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [cur, data?.generated_at, hasData, refreshing, translateIndustry]);

  const genDigest = async (ind: Industry) => {
    const generation = data?.generated_at ?? "unknown";
    const key = digestIdentity(ind);
    const run = (digestRuns.current.get(key) ?? 0) + 1;
    digestRuns.current.set(key, run);
    const update = (digest: Digest) => { if (digestRuns.current.get(key) === run) setDigests(d => ({ ...d, [key]: digest })); };
    if (!hasLlm()) { update({ needKey: true }); return; }
    const items = ind.items.slice(0, 25);
    const sources = items.map(it => `- ${it.time} ${it.source}｜${it.title}｜${it.url}`).join("\n");
    update({ loading: true, sources, generation });
    const ctx = items.map(it => `[${it.time}] ${it.source}｜${displayedHeadlineTranslation(it, translationCache.current) || it.title}`).join("\n");
    const prompt = `根据页面数据里「${ind.name}」赛道的近期资讯，提炼「今日要点」3-5 条：每条一句话（≤40 字），只客观陈述重要事件 / 趋势，不推荐标的、不预测涨跌、不构成建议。直接用「- 」列点，不要多余前后缀。`;
    try {
      let acc = "";
      await chatStream([{ role: "user", content: prompt }], `${ind.name}赛道资讯：\n${ctx}`, {
        onDelta: t => { acc += t; update({ loading: true, text: acc, sources, generation }); },
      });
      update({ text: acc, sources, generation });
    } catch (e) { update({ err: e instanceof ApiError ? e.message : "生成失败", sources, generation }); }
  };

  // 一键提炼全部赛道要点（串行，带进度；单赛道按需的按钮仍保留）
  const genAll = async () => {
    if (!hasLlm()) { if (cur) void genDigest(cur); return; }
    const targets = industries.filter((i) => i.items.length > 0);
    setBulk({ running: true, done: 0, total: targets.length });
    for (const ind of targets) {
      await genDigest(ind);
      setBulk((b) => ({ ...b, done: b.done + 1 }));
    }
    setBulk((b) => ({ ...b, running: false }));
  };

  const dg = cur ? digests[digestIdentity(cur)] : undefined;
  const tr = cur ? titleTranslations[cur.key] : undefined;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-3">
          <span>
            {hasData ? `${data!.stats.total_sources} 个公开源 · 近 ${data!.recent_days} 天 · 更新于 ${data!.generated_at}${data!.stats.failed_industries ? ` · ${data!.stats.failed_industries} 个赛道这次没取到` : ""}` : "12 赛道 · 106 个公开源"}
          </span>
          {/* 🔴 先给存档、后台刷 ⇒ 用户必须看得出他现在看的是**哪一份**：
              刷新中 = 下面是存档、新的在路上；刷新没成功 = 下面仍是存档，别让他以为是最新的。 */}
          {refreshing && hasData && (
            <span className="inline-flex items-center gap-1 rounded-xs bg-layer px-1.5 py-0.5 text-micro text-2">
              <Loader2 className="h-3 w-3 animate-spin" /> 刷新中（下面是上次的存档）
            </span>
          )}
          {loading && <span className="text-micro">正在取，这一页还没有存档…</span>}
          {staleNote && <span className="text-micro text-warn">{staleNote}</span>}
        </span>
        <div className="flex items-center gap-2">
          {hasData && (
            <Button size="sm" variant="secondary" onClick={genAll} disabled={bulk.running || refreshing}
              icon={bulk.running ? <Loader2 className="animate-spin" /> : <SquareTerminal strokeWidth={1.75} />}>
              {bulk.running ? <span className="num">提炼中 {bulk.done}/{bulk.total}</span> : "提炼全部要点"}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={refresh} disabled={refreshing || bulk.running}
            icon={refreshing ? <Loader2 className="animate-spin" /> : <RefreshCw strokeWidth={1.75} />}>
            {refreshing ? "抓取中…" : "刷新"}
          </Button>
        </div>
      </div>

      {err && (
        <div className="mb-3 flex items-center gap-2 text-sm alert-error">
          <AlertCircle className="h-4 w-4 shrink-0" /> {err}
        </div>
      )}

      {!hasData && !err && !loading ? (
        <p className="py-8 text-center text-body text-3">
          还没有抓取资讯。点右上角「刷新」拉取，约 20–40 秒。
        </p>
      ) : (
        <>
          {/* 赛道筛选：筛选 chip，不用每赛道一种颜色 */}
          <div role="group" aria-label="赛道" className="mb-4 flex flex-wrap gap-1">
            {industries.map((ind) => (
              <button key={ind.key} onClick={() => setActive(ind.key)} aria-pressed={active === ind.key}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded border px-2 text-caption transition-colors",
                  active === ind.key
                    ? "border-accent/60 bg-accent/10 text-1"
                    : "border-line-strong text-2 hover:bg-layer hover:text-1",
                )}>
                {ind.name}<span className="num text-micro text-3">{ind.items.length}</span>
              </button>
            ))}
          </div>

          {cur && (
            <>
              <div className="mb-3 flex min-h-7 flex-wrap items-center justify-between gap-2 text-caption">
                <span className="text-3">
                  {tr?.status === "running" ? (
                    <span className="inline-flex items-center gap-1.5 text-1"><Loader2 className="h-3.5 w-3.5 animate-spin" /> AI 正在翻译标题 {tr.done}/{tr.total}</span>
                  ) : tr?.status === "done" ? (
                    <span className="text-2">AI 标题翻译 {tr.done}/{tr.total}</span>
                  ) : tr?.status === "partial" ? (
                    <span className="text-warn">标题已翻译 {tr.done}/{tr.total}，其余保留原文{tr.error ? `（${tr.error}）` : ""}</span>
                  ) : tr?.status === "need-key" ? (
                    <span>标题尚未翻译 · <Link to="/settings" className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">先接入 AI</Link></span>
                  ) : (
                    <span>标题翻译将在资讯刷新后自动开始</span>
                  )}
                </span>
                {(tr?.status === "partial" || tr?.status === "done" || tr?.status === "need-key") && (
                  <button
                    onClick={() => void translateIndustry(cur, data?.generated_at ?? "manual", tr.status === "done")}
                    disabled={refreshing}
                    className="text-muted-foreground hover:text-1 disabled:opacity-50"
                  >
                    {tr.status === "done" ? "重新翻译" : "继续翻译"}
                  </button>
                )}
              </div>

              {/* 今日要点：AI 生成的内容左边用强调色细线标记 */}
              <div className="mb-4 rounded-lg border-l border-accent/70 bg-layer/60 px-3 py-2.5">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-body font-semibold text-1">
                    今日要点 · {cur.name}
                  </span>
                  {(dg?.text || dg?.err || dg?.needKey) && (
                    <button onClick={() => genDigest(cur)} className="text-caption text-2 hover:text-1">重新提炼</button>
                  )}
                </div>
                {dg?.loading ? (
                  <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-3.5 w-3.5 animate-spin" /> AI 正在读这个赛道的资讯…</p>
                ) : dg?.text ? (
                  <>
                    <div className="prose prose-sm dark:prose-invert max-w-none text-foreground"><ReactMarkdown remarkPlugins={[remarkGfm]} components={noRemoteImages}>{dg.text}</ReactMarkdown></div>
                    <div className="mt-2"><SaveNoteButton kind="今日要点" title={`${cur.name} 今日要点 · ${dg.generation}`} content={`${dg.text}\n\n资讯批次：${dg.generation}\n\n来源：\n${dg.sources ?? ""}`} /></div>
                  </>
                ) : dg?.needKey ? (
                  <p className="text-body text-2">Agent 还没有可用模型。<Link to="/settings" className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">先选择模型</Link>，就能提炼这个赛道的今日要点。</p>
                ) : dg?.err ? (
                  <p className="text-body text-1 err-icon">{dg.err}</p>
                ) : (
                  <Button size="sm" variant="secondary" onClick={() => genDigest(cur)} icon={<SquareTerminal strokeWidth={1.75} />}>
                    让 Agent 提炼今日要点
                  </Button>
                )}
              </div>

              {/* 资讯列表 */}
              {!!cur.failedSources && (
                <p className="mb-2 text-caption text-warn">另有 {cur.failedSources} 个来源这次没取到，下面不含它们的条目。</p>
              )}
              <div className="space-y-2">
                {cur.items.length === 0 ? (
                  cur.error
                    ? <p className="py-6 text-center text-body text-warn">这个赛道这次没取到（{cur.error}），不是没有更新。稍后点「刷新」再试</p>
                    : <p className="py-6 text-center text-sm text-3">近 {data!.recent_days} 天该赛道暂无更新</p>
                ) : (
                  cur.items.map((it, i) => {
                    const zh = displayedHeadlineTranslation(it, translationCache.current);
                    const translated = Boolean(zh && zh !== it.title);
                    return (
                      <a key={i} href={it.url} target="_blank" rel="noreferrer"
                        className="group flex items-start gap-3 border-b border-line pb-2 text-body last:border-0">
                        <span className="w-24 shrink-0 pt-0.5 num text-caption text-3">{it.time}</span>
                        <span className="w-20 shrink-0 truncate pt-0.5 text-caption text-2">{it.source}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block group-hover:text-1">{zh || it.title}</span>
                          {translated && <span className="mt-0.5 block text-caption leading-relaxed text-3">{it.title}</span>}
                        </span>
                        <ExternalLink className="mt-1 h-3 w-3 shrink-0 text-transparent group-hover:text-2" />
                      </a>
                    );
                  })
                )}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

// 关注股公告 / 新闻聚合：从本地关注列表取代码，复用个股接口批量拉取、按时间倒序合并。
// 只做公开信息聚合，标的均为用户自己关注列表里的，不预置、不推荐。
interface FeedRow { code: string; name: string; when: string; title: string; meta?: string; url?: string }
/** rows = 取到的；failed = 这一轮没取到的代码（不能算成「没有资讯」） */
interface Feed { rows: FeedRow[]; failed: string[] }
const MAX_ROWS = 60;

function WatchlistFeed({ kind, focused }: { kind: "filings" | "news"; focused?:string }) {
  const [codes, setCodes] = useState<string[]>(()=>focused?[focused]:loadWatch());
  const [depNote, setDepNote] = useState<string | null>(null);

  // 打开先给存档、后台再刷：这里要按关注列表逐个拉，条数一多就是好几秒
  const load = useCallback(async (doRefresh: boolean): Promise<Feed> => {
    const cs = codes;
    if (!cs.length) return { rows: [], failed: [] };
    setDepNote(null);
    {
      // 股名（一次批量），失败则退回显示代码
      const nameOf: Record<string, string> = {};
      try {
        const quotes = await api.quote(cs.join(","));
        for (const c of cs) if (quotes[c]?.name) nameOf[c] = quotes[c].name;
      } catch { /* 忽略：无股名不影响公告/新闻 */ }

      const out: FeedRow[] = [];
      let failed: string[];
      if (kind === "filings") {
        const g = await gatherWatchFeed<Announcement>(cs, (c) => api.announcements(c, doRefresh));
        if (g.failed.length === cs.length) throw new Error(allFailedMessage(cs.length, "的公告", g.errors));
        failed = g.failed;
        for (const { code: c, items } of g.got)
          for (const x of items)
            out.push({ code: c, name: nameOf[c] || c, when: x.date, title: x.title.replace(/^[^:：]*[:：]/, ""), meta: x.type, url: x.url });
      } else {
        const g = await gatherWatchFeed<NewsItem>(cs, (c) => api.news(c, doRefresh));
        const dep = g.errors.find((e): e is ApiError => e instanceof ApiError && e.status === 501);
        if (dep && g.got.every((x) => !x.items.length)) { setDepNote(dep.message); return { rows: [], failed: [] }; }
        if (g.failed.length === cs.length) throw new Error(allFailedMessage(cs.length, "的新闻", g.errors));
        failed = g.failed;
        for (const { code: c, items } of g.got)
          for (const x of items)
            out.push({ code: c, name: nameOf[c] || c, when: x.发布时间 || "", title: x.新闻标题 || "", url: x.新闻链接 });
      }
      // 按真实时间倒序：多新闻源的时间字符串格式不统一（有无秒/斜杠日期），字典序会排乱
      const ts = (s: string) => {
        const raw = (s || "").trim();
        let t = Date.parse(raw);
        if (Number.isNaN(t)) t = Date.parse(raw.replace(" ", "T"));
        return Number.isNaN(t) ? 0 : t;
      };
      out.sort((p, q) => ts(q.when) - ts(p.when));
      return { rows: out.slice(0, MAX_ROWS), failed };
    }
  }, [kind, codes]);

  const { data, err, loading, refreshing, staleNote, refresh: rerun } =
    useArchiveThenRefresh<Feed>(load, [kind, codes.join(",")]);
  const rows = data?.rows ?? [];
  const failed = data?.failed ?? [];
  const what = kind === "filings" ? "公告" : "新闻";

  // 刷新时顺便把关注列表重新读一遍（用户可能刚在别的页面加了自选）
  const refresh = () => {
    const cs = focused?[focused]:loadWatch();
    if (cs.join(",") !== codes.join(",")) setCodes(cs);   // 变了 → deps 变 → 自动重来
    else rerun();
  };

  if (!codes.length) {
    return (
      <div className="py-6 text-body">
        <p className="text-1">自选里还没有股票，这里还没有可汇总的{kind === "filings" ? "公告" : "新闻"}。</p>
        <ol className="mt-2 space-y-0.5 text-caption text-3">
          <li>1. 到「自选与持仓」加几只 A 股</li>
          <li>2. 回到这里，按时间倒序汇总它们最近的公告和新闻</li>
          <li>3. 点股票名看走势，点标题看原文</li>
        </ol>
        <Link to="/my-stocks?tab=watch" className="mt-3 inline-flex h-8 items-center rounded border border-line-strong px-3 text-caption text-1 hover:bg-layer">添加自选</Link>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-caption text-3">
          <Star className="h-3.5 w-3.5" strokeWidth={1.75} /> {focused?`当前股票 ${focused}`:`自选 ${codes.length} 只`} · 共 {rows.length} 条{kind === "filings" ? "公告" : "新闻"}（近期）
          {/* 🔴 先给存档、后台刷 ⇒ 得让人看得出现在这一屏是哪一份 */}
          {refreshing && rows.length > 0 && (
            <span className="inline-flex items-center gap-1 rounded-xs bg-layer px-1.5 py-0.5 text-micro text-2">
              <Loader2 className="h-3 w-3 animate-spin" /> 刷新中（下面是上次的存档）
            </span>
          )}
          {loading && <span className="text-micro">正在取，这一页还没有存档…</span>}
          {staleNote && <span className="text-micro text-warn">{staleNote}</span>}
        </span>
        <Button size="sm" variant="ghost" onClick={refresh} disabled={loading || refreshing}
          icon={refreshing ? <Loader2 className="animate-spin" /> : <RefreshCw strokeWidth={1.75} />}>
          {refreshing ? "拉取中…" : "刷新"}
        </Button>
      </div>

      {err && (
        <div className="mb-3 flex items-center gap-2 text-sm alert-error">
          <AlertCircle className="h-4 w-4 shrink-0" /> {err}
        </div>
      )}

      {failed.length > 0 && (
        <p className="mb-2 text-caption text-warn">另有 {failed.length} 只这次没取到{what}：{failed.join("、")}。下面的列表里不含它们，不代表它们没有{what}。</p>
      )}

      {depNote ? (
        <p className="py-6 text-center text-caption text-warn">{depNote}（安装后新闻即可用）</p>
      ) : loading && rows.length === 0 ? (
        <p className="flex items-center justify-center gap-2 py-8 text-body text-2"><Loader2 className="h-3.5 w-3.5 animate-spin" /> 正在汇总关注股的{kind === "filings" ? "公告" : "新闻"}…</p>
      ) : err && !data ? null : rows.length === 0 ? (
        // ↑ 全部没取到、也没有存档：上面的错误条已经说了，不能再在下面写「近期暂无」（审计第二轮 C8）
        <p className="py-8 text-center text-body text-3">{failed.length ? `取到的 ${codes.length - failed.length} 只` : "关注列表里的个股"}近期暂无{what}。</p>
      ) : (
        <div className="space-y-2">
          {rows.map((r, i) => (
            // 股票名点开个股抽屉，标题点开原文；两个链接分开，不嵌套
            <div key={i} className="group flex items-baseline gap-3 border-b border-line pb-2 text-body last:border-0">
              <span className="w-20 shrink-0 num text-caption text-3">{(r.when || "").slice(kind === "filings" ? 0 : 5, kind === "filings" ? 10 : 16)}</span>
              <span className="w-20 shrink-0 truncate text-caption"><StockLink code={r.code} name={r.name} /></span>
              {kind === "filings" && r.meta && <span className="hidden w-20 shrink-0 truncate text-caption text-3 sm:block">{r.meta}</span>}
              {r.url
                ? <a href={r.url} target="_blank" rel="noreferrer" className="flex flex-1 items-baseline gap-1 hover:text-1">{r.title}<ExternalLink className="h-3 w-3 shrink-0 text-transparent group-hover:text-2" /></a>
                : <span className="flex-1">{r.title}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function Intel() {
  // 当前 Tab 由路由驱动（/intel/:tab），可以直接收藏、分享；侧栏只到市场资讯这一级。不认识的参数回落到上次看的栏目
  const { tab: tabParam } = useParams();
  const navigate = useNavigate();
  const [params]=useSearchParams();
  const requested=params.get("symbol")??"";
  const focused=/^\d{6}$/.test(requested)?requested:undefined;
  // 没带栏目时落到上次看的栏目（第一次来是赛道资讯：不用先加自选就有内容）
  const [remembered] = useState(() => storageGet(LAST_TAB));
  const tab = TABS.some((t) => t.key === tabParam) ? tabParam! : TABS.some((t) => t.key === remembered) ? remembered! : TABS[0]!.key;
  const cur = TABS.find((t) => t.key === tab)!;
  useEffect(() => { storageSet(LAST_TAB, tab); }, [tab]);

  useAiPage({
    key: `intel:${tab}`,
    title: `市场资讯 · ${cur.label}`,
    context: `市场资讯 · 当前栏目「${cur.label}」。可选栏目：${TABS.map((t) => t.label).join("、")}。`,
    suggestions: ["这个栏目适合看什么", "帮我把要点提炼一下", "有哪些值得追的线索"],
  });

  return (
    <div>
      <PageHeader title="市场资讯" />

      {/* 栏目：导航形态（下划线指示），由路由驱动 */}
      <div role="tablist" aria-label="资讯栏目" className="mb-4 flex max-w-full items-center gap-1 overflow-x-auto border-b border-line [scrollbar-width:none]">
        {GROUPS.map(({ key, label }) => (
          <button key={key} role="tab" aria-selected={cur.group === key} onClick={() => navigate(`/intel/${key}${focused ? `?${params.toString()}` : ""}`)}
            className={cn("relative inline-flex shrink-0 items-center whitespace-nowrap px-2.5 py-2 text-body transition-colors",
              cur.group === key ? "font-medium text-1 after:absolute after:inset-x-2.5 after:-bottom-px after:h-0.5 after:bg-accent" : "text-2 hover:text-1")}>
            {label}
          </button>
        ))}
      </div>

      {focused&&["filings","news"].includes(cur.key)&&<div className="mb-3 flex items-center gap-3 text-caption text-2"><span>仅查看 <span className="font-mono">{focused}</span></span><button className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" onClick={()=>navigate(`/intel/${cur.key}`)}>查看全部自选</button><Link className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current" to={intelReturnLocation(focused, workbenchRestore(params).group, workbenchRestore(params).firstSymbol ?? focused, params.get("groupSymbol"))}>返回个股工作台</Link></div>}
      {/* meta 印的是源名，不是「已接入」：别的栏目接的是别的源 */}
      <Panel title={cur.group === "filings" ? "自选动态" : cur.label} meta={cur.desc}
        actions={cur.group === "filings" && <Tabs variant="chip" size="sm" label="自选动态的来源" value={cur.key} onChange={(kind) => navigate({ pathname: `/intel/${kind}`, search: focused ? `?${params.toString()}` : "" })}
          options={[{ key: "filings", label: "公告" }, { key: "news", label: "新闻" }]} />}>
        {cur.key === "investment-news" ? (
          <InvestmentNewsPanel />
        ) : cur.key === "filings" ? (
          <WatchlistFeed key={`filings:${focused??"watch"}`} kind="filings" focused={focused} />
        ) : cur.key === "news" ? (
          <WatchlistFeed key={`news:${focused??"watch"}`} kind="news" focused={focused} />
        ) : cur.key === "events" ? (
          <EventsPanel />
        ) : (
          <>
            <p className="py-8 text-center text-body text-3">这个栏目还在规划。</p>
          </>
        )}
      </Panel>

      <p className="mt-3 text-caption text-3">只做公开信息聚合，不推荐、不预测涨跌。今日要点由你接入的模型根据这一批资讯提炼。</p>
      <Disclaimer />
    </div>
  );
}

/**
 * 事件概率 —— 预测市场（Polymarket / Kalshi）对宏观事件的公开定价。
 *
 * 🔴 三条渲染纪律：
 *    ① 概率**与结算日同屏**（一个没有结算日的概率说不清是在问哪一天的事）
 *    ② 取数层的「读法」护栏与数字同段，不改写、不省略
 *    ③ 只取到一部分时明说 partial —— 否则用户以为"就这么几条"
 */
function EventsPanel() {
  const { data, err, loading, refreshing, staleNote, refresh } =
    useArchiveThenRefresh<MacroProbability>((r) => api.macroProbability(r), []);

  const byTopic = new Map<string, MacroProbItem[]>();
  for (const it of data?.items ?? []) byTopic.set(it.topic, [...(byTopic.get(it.topic) ?? []), it]);

  return (
    <div className="mt-3">
      <EventsStatus data={data} err={err} loading={loading} refreshing={refreshing} staleNote={staleNote} refresh={refresh} />

      {[...byTopic.entries()].map(([topic, items]) => (
        <div key={topic} className="mt-4">
          <h4 className="mb-2 text-body font-semibold text-1">{topic}</h4>
          <div className="overflow-x-auto">
            <table className="w-full text-body">
              <thead className="bg-layer/60 text-micro text-3">
                <tr>
                  <th className="px-2 py-1 text-left font-normal">合约在问什么</th>
                  <th className="px-2 py-1 text-right font-normal">概率</th>
                  <th className="px-2 py-1 text-left font-normal">结算日</th>
                  <th className="px-2 py-1 text-right font-normal">24h 成交量</th>
                  <th className="px-2 py-1 text-left font-normal">来源</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it, i) => (
                  <tr key={`${it.title}-${i}`} className="border-t border-line hover:bg-layer/50">
                    <td className="px-2 py-2">{it.title}{it.leg && <span className="ml-1 text-micro text-3">（{it.leg}）</span>}</td>
                    <td className="px-2 py-2 text-right num font-semibold">
                      {it.prob === null ? "—" : `${(it.prob * 100).toFixed(1)}%`}
                    </td>
                    <td className="px-2 py-2 num text-caption text-2">{it.settle || "—"}</td>
                    <td className="px-2 py-2 text-right num text-caption text-2">
                      {it.volume === null ? "—" : it.volume.toLocaleString("en-US")}
                    </td>
                    <td className="px-2 py-2 text-caption text-3">{it.source}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}

      {/* 🔴 护栏与数字同屏 —— 照抄取数层原话，不改写 */}
      {data && data.how_to_read.length > 0 && (
        <div className="mt-4 border-t border-line pt-3">
          <p className="mb-1 text-body font-semibold text-1">怎么读这组数</p>
          {data.how_to_read.map((h: string) => (
            <p key={h} className="text-micro leading-relaxed text-2">{h}</p>
          ))}
        </div>
      )}
    </div>
  );
}

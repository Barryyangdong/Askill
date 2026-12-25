import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { workspaceReturn } from "@/lib/workspaceJourney";
import { BookOpenCheck, Layers, ListChecks, Plus, RefreshCw, ScanSearch, SlidersHorizontal, TrendingDown, Upload } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { IconButton } from "@/components/ui/IconButton";
import { InfoButton } from "@/components/ui/InfoButton";
import { StatusChip } from "@/components/ui/StatusChip";
import { ToolbarGroup } from "@/components/ui/Toolbar";
import { DataState } from "@/components/ui/DataState";
import { PageHeader } from "@/components/ui/PageHeader";
import { Tabs } from "@/components/ui/Tabs";
import type { LucideIcon } from "lucide-react";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { TradeCsvImport, type TradeImportDone } from "@/components/TradeCsvImport";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { readCostMethod } from "@/lib/holdings";
import { storageGet, storageSet } from "@/lib/storage";
import { useTradingDay } from "@/lib/tradingDay";
import type { AttributionView, EnvView, ExcursionView, JournalRow } from "@/lib/journal";
import { useJournal, useJournalExtra } from "@/journal/useJournal";
import { Drawer, Panel } from "@/journal/bits";
import { ImportReview, type ReviewEditing } from "@/journal/ImportReview";
import { PersonalReport } from "@/journal/PersonalReport";
import type { EntryView } from "@/journal/tradeProfile";
import { importReview } from "@/journal/importReviewModel";
import { EquityBaseEditor, FeeSettings, RecordForm, RulesEditor } from "@/journal/forms";
import { RecordsTab } from "@/journal/RecordsTab";
import { LossTab } from "@/journal/LossTab";
import { PlanTab } from "@/journal/PlanTab";
import { ModesTab } from "@/journal/ModesTab";
import { journalTab, type JournalTab } from "@/journal/tabs";
import { Notice } from "@/components/ui/Notice";

const TABS: { key: JournalTab; label: string; icon: LucideIcon }[] = [
  { key: "records", label: "交易记录", icon: BookOpenCheck },
  { key: "profile", label: "个人报告", icon: ScanSearch },
  { key: "review", label: "盈亏分析", icon: TrendingDown },
  { key: "plans", label: "按计划了吗", icon: ListChecks },
  { key: "modes", label: "我的打法", icon: Layers },
];
const LAST_TAB = "journal.tab";

type DrawerKind = "record" | "import" | "settings";
const DRAWER_TITLE: Record<DrawerKind, string> = { record: "记一笔", import: "导入成交单", settings: "费率与账户" };

type OpenJournalTab = (tab: "records" | "review" | "profile", ids?: string[]) => void;

/** 只核对这批流水，避免导入 ETF 或只有买入时，把以前的盈亏当成本次结果。 */
export function ImportNextSteps({ rows, ids, onOpen, hide, editing }: {
  rows: JournalRow[]; ids: string[]; onOpen: OpenJournalTab; hide: boolean; editing?: ReviewEditing;
}) {
  const review = useMemo(() => importReview(rows, ids), [rows, ids]);
  const { matched } = review;
  if (!matched.length) return (
    <p>这批流水没有可统计的 A 股股票交易。可到<Link className="link" to="/my-stocks?tab=hold">「我的股票」的持仓页</Link>查看交易流水。</p>
  );
  const realized = matched.some(r => r.realized_pnl !== null);
  return (
    <>
      {review.count > 0 && <div className="flex flex-wrap items-center gap-2">
        <span>无须逐笔标注就能看个人报告。</span>
        <Button variant="primary" icon={<ScanSearch />} onClick={() => onOpen("profile", ids)}>自动分析交易模式</Button>
      </div>}
      <ImportReview review={review} hide={hide} editing={editing} />
      <p>{realized ? `这批成交涉及 ${matched.length} 轮 A 股交易。盈亏分析按整本日志统计。` : "这批交易还没有已实现盈亏，可以先补充打法和备注。"}</p>
      <div className="flex flex-wrap gap-2">
        {realized && <Button variant={review.count ? "secondary" : "primary"} onClick={() => onOpen("review")}>查看盈亏分析</Button>}
        <Button variant={realized ? "secondary" : "primary"} onClick={() => onOpen("records")}>查看交易记录</Button>
      </div>
    </>
  );
}

/** 结果跟随抽屉挂载，关掉后才返回的写入仍刷新日志，但不影响下一次导入。写进去以后收起表单，只留这批的结果和下一步。 */
function JournalImport({ hide, journal, onOpen }: { hide: boolean; journal: ReturnType<typeof useJournal>; onOpen: OpenJournalTab }) {
  const { st, revision, busy, staleWhy, reload } = journal;
  const [saved, setSaved] = useState<(TradeImportDone & { revision: number }) | null>(null);
  const receipt = useRef<HTMLElement>(null);
  useEffect(() => { if (saved) receipt.current?.scrollIntoView({ block: "nearest" }); }, [saved]);
  return (
    <>
      {saved && (
        <section ref={receipt} className="min-w-0 space-y-2 rounded-lg border border-line bg-layer/40 p-3 text-caption text-2">
          <p role="status" className="font-semibold text-1">导入了 {saved.imported} 笔，原来的流水备份在 {saved.backup}。</p>
          {busy || st.state === "loading" || (st.state === "done" && !staleWhy && revision === saved.revision) ? <p>正在更新交易日志…</p>
            : staleWhy || st.state === "failed" ? <p>交易日志还未更新，请勿重复导入。<Button variant="link" onClick={reload}>重新读取</Button></p>
            : !st.data.available ? <p>请先检查交易日志的费率与账户设置。</p>
            : <ImportNextSteps rows={st.data.rows} ids={saved.ids} onOpen={onOpen} hide={hide} editing={{ act: journal.act, playbooks: st.data.playbooks }} />}
        </section>
      )}
      {saved ? <div><Button onClick={() => setSaved(null)}>再导一份</Button></div>
        : <TradeCsvImport inline method={readCostMethod()} hide={hide} onDone={(_data, result) => { setSaved({ ...result, revision }); reload(); }} />}
    </>
  );
}

/**
 * 交易日志:自己的每笔交易对上入场那天的情绪和板位,时间久了能回答「我在情绪弱的日子是不是明显更差」。
 * 🔴 个人交易数据只给这一页看:不登记 AI 页面上下文(不调 useAiPage),不进任何 AI 提问,也不进 MCP。
 * 🔴 只统计自己的历史行为,不预测市场、不给下一笔建议。
 */
export function Journal({ infoOpen = false }: { /** 一进来就展开页头的说明和状态（测试用） */ infoOpen?: boolean } = {}) {
  const { tab: rawTab } = useParams();
  const tab = journalTab(rawTab, storageGet(LAST_TAB));
  useEffect(() => { storageSet(LAST_TAB, tab); }, [tab]);
  const navigate = useNavigate();
  const { search } = useLocation();
  const { on: hide } = usePrivacyMode();
  const td = useTradingDay();
  const journal = useJournal();
  const { st, staleWhy, busy, revision, reload, act } = journal;
  const ready = st.state === "done" && st.data.available;
  const emptyRecords = st.state === "done" && st.data.available && !st.data.rows.length && (tab === "records" || tab === "review" || tab === "profile");
  // 要取行情的视图只在用到它的栏目取;记了一笔、改了设置(revision 变了)跟着重取
  const env = useJournalExtra<EnvView>("journal_env", revision, ready && (tab === "records" || tab === "review"));
  const excursion = useJournalExtra<ExcursionView>("journal_excursion", revision, ready && tab === "review");
  const attribution = useJournalExtra<AttributionView>("journal_attribution", revision, ready && tab === "plans");
  const [profileBatch, setProfileBatch] = useState<string[]>();
  const entry = useJournalExtra<EntryView>("journal_entry", revision, ready && tab === "profile");
  const extraBusy = (tab === "profile" && entry.busy) || env.busy || (tab === "review" && excursion.busy) || (tab === "plans" && attribution.busy);
  const [drawer, setDrawer] = useState<DrawerKind | null>(null);
  const close = useCallback(() => setDrawer(null), []);
  const openShares = useMemo(() => {
    const m = new Map<string, number>();
    if (st.state === "done" && st.data.available) for (const e of st.data.episodes) if (!e.closed) m.set(e.symbol, e.open_shares);
    return (s: string) => m.get(s);
  }, [st]);
  const pick = (t: JournalTab) => {
    const path = `/journal/${t}`;
    const url = new URL(workspaceReturn(path + search) ?? path, "https://workspace.invalid");
    const back = workspaceReturn(new URLSearchParams(search).get("returnTo"));
    if (back) {
      url.searchParams.set("source", new URL(back, url.origin).pathname);
      url.searchParams.set("returnTo", back);
    }
    navigate(url.pathname + url.search);
  };
  const toImport = () => setDrawer("import");
  const toRecord = () => setDrawer("record");

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        title="交易日志"
        description={emptyRecords ? "A 股股票 · 不发给 AI" : "仅本机 · 不发给 AI"}
        info={<InfoButton label="交易日志的说明" defaultOpen={infoOpen}><p>成交、持仓和盈亏只存在本机，不发给 AI。</p><p>仅统计自己记录的 A 股股票交易。</p><p>交易日志只存在本机的数据目录里，不上传，也不发给 AI。</p></InfoButton>}
        status={staleWhy && st.state === "done"
          ? <StatusChip tone="warn" text="不是最新" detailLabel="数据状态" defaultOpen={infoOpen}><p role="status">这次没读到最新数据（{staleWhy}），下面是上一次读到的。</p></StatusChip>
          : undefined}
        actionsLabel="交易日志工具"
        actions={(
          <>
            <ToolbarGroup>
              <IconButton label="刷新" hint="重新读一遍" icon={<RefreshCw />} busy={busy || extraBusy} disabled={busy} onClick={reload} />
              {st.state === "done" && <IconButton label="费率与账户" icon={<SlidersHorizontal />} onClick={() => setDrawer("settings")} />}
            </ToolbarGroup>
            {ready && !emptyRecords && (
              <ToolbarGroup>
                <IconButton label="导入成交单" data-keep-label icon={<Upload />} onClick={toImport}>导入成交单</IconButton>
                <IconButton primary label="记一笔" icon={<Plus />} onClick={toRecord}>记一笔</IconButton>
              </ToolbarGroup>
            )}
          </>
        )}
      />
      <Tabs variant="nav" label="交易日志的栏目" className="mb-4 max-sm:justify-between max-sm:[&>button]:min-h-11 max-sm:[&>button]:px-1" value={tab} onChange={next => { setProfileBatch(undefined); pick(next); }}
        options={TABS.map(({ key, label, icon: Icon }) => ({ key, label: <><Icon className="hidden h-3.5 w-3.5 sm:block" strokeWidth={1.75} aria-hidden="true" />{label}</> }))} />

      {st.state === "loading" ? <div className="panel p-5"><DataState loading skeleton="table" rows={6} /></div>
        : st.state === "failed" ? <div className="panel p-5"><DataState error={st.why || "原因不明"} errorTitle="交易日志没读到" onRetry={reload} /></div>
        : !st.data.available ? (
          <div className="space-y-4">
            <Panel title="交易日志的设置有问题，先修好才能算" hint="读到的设置不完整或不合规则。原来的记录没有动；按自己的账户把费率和规矩重新填一遍、保存，就能恢复。">
              <Notice role="status" className="text-xs text-2">{st.data.reason}</Notice>
            </Panel>
            <section className="panel p-4 sm:p-5"><FeeSettings settings={st.data.settings} act={act} /></section>
            <Panel title="你自己的规矩"><RulesEditor settings={st.data.settings} act={act} /></Panel>
          </div>
        )
        : tab === "profile" && st.data.rows.length ? <PersonalReport key={profileBatch?.[0] ?? "ledger"} rows={st.data.rows} entry={entry.busy ? { state: "loading" } : entry.st} hide={hide} batch={profileBatch} />
        : tab === "modes" ? <ModesTab modes={st.data.modes} playbooks={st.data.playbooks} act={act} />
        : tab === "plans" ? <PlanTab v={st.data} attribution={attribution.st} hide={hide} act={act} />
        : tab === "review" && st.data.rows.length ? <LossTab v={st.data} env={env.st} excursion={excursion.st} hide={hide} />
        : <RecordsTab v={st.data} env={env.st} hide={hide} act={act} want={td.pinned ? td.date : null} onImport={toImport} onRecord={toRecord} />}

      <Drawer open={drawer !== null} onClose={close} title={drawer ? DRAWER_TITLE[drawer] : ""}>
        {drawer === "record" && st.state === "done" && st.data.available && (
          <RecordForm today={st.data.today} playbooks={st.data.playbooks} hide={hide} act={act} openShares={openShares} />
        )}
        {drawer === "import" && <JournalImport hide={hide} journal={journal} onOpen={(next, ids) => { setProfileBatch(ids); close(); pick(next); }} />}
        {drawer === "settings" && st.state === "done" && (
          <>
            <FeeSettings settings={st.data.settings} act={act} />
            {st.data.available && (
              <section className="space-y-1.5">
                <h3 className="text-body font-semibold text-1">账户规模</h3>
                <p className="text-caption text-3">填了才能算在险资金、单日亏损占账户多少；只存在本机。</p>
                <EquityBaseEditor value={st.data.settings.equity_base} hide={hide} hint={null} act={act} />
              </section>
            )}
            <section className="space-y-1 border-t border-line pt-3 text-caption text-3">
              <h3 className="text-body font-semibold text-1">口径</h3>
              <p>一笔交易 = 同一代码从空仓买进到卖光的一轮，由「我的股票」的交易流水推出来，不另存成交。成本按移动加权平均。</p>
              <p>盈亏 % 的分母是不含费用的买入成本；金额是净额，扣了买卖费用。成交没填费用的按费率估，标「估」；「我的股票」那边没填的按 0 算，两页金额可能差几块钱。</p>
              <p>印花税、过户费没改过的按成交日期查法定税费表（2023-08-28 印花税减半、2022-04-29 过户费下调）。现金分红单独记、不进盈亏，单笔详情里给出算上分红的结果；送转按比例改股数，总成本不变。</p>
              <p>当天卖出超过开盘前持有的股数，标「底仓未核」：同日买卖不认定为可执行的 A 股做 T。只算 A 股股票。</p>
            </section>
          </>
        )}
      </Drawer>

      <Disclaimer />
    </div>
  );
}

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { AlertCircle, Plus, X } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FormActions, FormField, FormToolbar } from "@/components/ui/FormToolbar";
import { Button } from "@/components/ui/Button";
import { GlassCard } from "@/components/ui/GlassCard";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { PositionImport } from "@/components/PositionImport";
import { SymbolSearch } from "@/components/SymbolSearch";
import { TradeCsvImport, type TradeImportDone } from "@/components/TradeCsvImport";
import { api, ApiError, SAVED_REFRESH_FAILED, type PortfolioData } from "@/lib/api";
import { backend } from "@/lib/backend";
import { modesHomeQuery } from "../modes/api";
import { FIELDS_OF, TRADE_TYPES, TRADE_TYPE_LABELS, emptyTradeForm, type CostMethod, type TradeForm, type TradeType } from "@/lib/holdings";
import { queryKeys } from "@/lib/query/keys";
import { cn } from "@/lib/utils";
import { isImeComposing } from "../../../core/lib/hotkeys";
import "./myStocks.css";

export type EntryPane = "record" | "import";

/** 导入的那批流水里的 A 股买入挂到一个我的模式（后端只挂买入、跳过别的）；回一句给人看的结果 */
async function tagImported(ids: readonly string[], modeId: string): Promise<string> {
  let tagged = 0;
  try {
    for (let i = 0; i < ids.length; i += 500) {
      const r = await backend.journalAct({ action: "mode_tag", trade_ids: ids.slice(i, i + 500), mode_id: modeId });
      tagged += (r.result as { tagged?: number }).tagged ?? 0;
    }
    return tagged ? `其中 ${tagged} 笔 A 股买入挂到了模式上，交易记录会按模式自动对账。` : "这批没有能挂模式的 A 股买入。";
  } catch (e) {
    return `流水已导入，挂到模式没成功（${e instanceof Error ? e.message : String(e)}）。可以到交易记录里逐笔挂。`;
  }
}
export const ENTRY_PANES: readonly { key: EntryPane; label: string }[] = [{ key: "record", label: "记一笔" }, { key: "import", label: "导入成交单" }];
export const isEntryPane = (v: string | null | undefined): v is EntryPane => v === "record" || v === "import";

/** 隐私模式下「记一笔」里自己的数（数量、成交价 / 成本、费用、到账金额）也显示成圆点；拆股比例不是金额（审计 C6） */
const PRIVATE_FIELDS = new Set(["shares", "price", "fee", "amount"]);
const SECRET_INPUT = { WebkitTextSecurity: "disc" } as CSSProperties;

const FIELD_LABEL: Record<TradeType, Partial<Record<"shares" | "price" | "fee" | "amount" | "ratio", [string, string]>>> = {
  buy: { shares: ["数量（股）", "如 100"], price: ["成交价", "如 12.5"], fee: ["费用（选填）", "佣金、税费合计"] },
  sell: { shares: ["数量（股）", "如 100"], price: ["成交价", "如 13.2"], fee: ["费用（选填）", "佣金、税费合计"] },
  dividend: { amount: ["到账金额（税后）", "如 320"] },
  split: { ratio: ["每 1 股变成几股", "10 转 5 填 1.5"] },
  opening: { shares: ["数量（股）", "如 100"], price: ["每股成本（可负）", "如 12.5"] },
};
const TYPE_HINT: Record<TradeType, string> = {
  buy: "费用（佣金、印花税、过户费等）计入买入成本。",
  sell: "卖出所得扣掉费用后算已实现盈亏，成本按持仓页选的成本法算。",
  dividend: "记账户实际到账的金额（税后）。分红单独算收入，不改持仓成本。",
  split: "送股、转增、拆股、合股都记这里：10 送 3 转 2 填 1.5，1 拆 4 填 4，10 合 1 填 0.1。数量按比例变，总成本不变。",
  opening: "开始记流水之前就有的持仓：写当时的数量和每股成本，日期写建仓日（不记得就写开始记账那天，收益率从这天算起）。",
};
/**
 * 买入挂到哪个「我的模式」：挂了的那笔，交易记录按那个模式前一个交易日记下的计划自动对账（在规矩内 / 规矩外）。
 * 只有一个我的模式时默认挂上，可改成不挂；没有我的模式时不出现。
 */
function ModePick({ modes, value, onChange, label }: { modes: readonly { id: string; name: string }[]; value: string; onChange: (v: string) => void; label: string }) {
  return (
    <FormField label={label}>
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} className={cn(INPUT, "w-44")}>
        <option value="">不挂</option>
        {modes.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
      </select>
    </FormField>
  );
}

const INPUT = "h-8 rounded border border-line-strong bg-3 px-2.5 text-body text-1 outline-none placeholder:text-3 focus:border-accent";

/**
 * 全站唯一的「记一笔 / 导入成交单」抽屉：交易记录页和持仓页的同名按钮打开的都是它。
 * 写进的是同一份交易流水（A 股、港股、美股都能记）；A 股股票的流水同时出现在交易记录里，打法和按不按规矩在交易记录逐笔标注。
 * 关着时用 hidden 藏着而不是卸载；两个分页只画当前那个（「记一笔」只有手工表单，「导入成交单」是成交单导入和截图识别）。
 * 记一笔填了一半的表单存在这里，切走再切回来还在；导入那边选好的文件切走就清掉。
 * 🔴 成交、持仓只在自己的账户里，不进 AI；只有用户主动选「从截图或表格识别」时，所选文件交给 AI 识别，核对后手动确认才保存。
 */
export function TradeEntry({ open, pane, onPane, onClose, method, hide, existingCodes, onSaved, onImported, importNote, onImportInput, startOpening = false }: {
  open: boolean; pane: EntryPane; onPane: (p: EntryPane) => void; onClose: () => void;
  method: CostMethod; hide: boolean;
  /** 已经持有的代码：识别截图时提示重复 */
  existingCodes: readonly string[];
  /** 记一笔写进去以后回来的整份持仓 */
  onSaved?: (data: PortfolioData) => void;
  onImported: (data: PortfolioData, r: TradeImportDone) => void;
  /** 导入成功后接着做什么（交易记录页给「自动分析我的交易」） */
  importNote?: ReactNode;
  onImportInput?: () => void;
  /** 一笔都没记过时，默认先记期初持仓 */
  startOpening?: boolean;
}) {
  const client = useQueryClient();
  const [form, setForm] = useState<TradeForm>(() => emptyTradeForm());
  // 我的模式（只要编号和名字）：取不到就不出现挂模式这一项
  const home = useQuery({ ...modesHomeQuery(), enabled: open });
  const modes = home.data ? home.data.mine : [];
  const only = modes.length === 1 ? modes[0]!.id : "";
  const [modePick, setModePick] = useState<string | null>(null);
  const modeId = modePick ?? only;
  const [importMode, setImportMode] = useState<string | null>(null);
  const importModeId = importMode ?? only;
  const [tagNote, setTagNote] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (patch: Partial<TradeForm>) => setForm((f) => ({ ...f, ...patch }));
  useEffect(() => {
    if (open && startOpening) setForm((f) => (f.type === "buy" && !Object.values({ ...f, type: "" }).some(Boolean) ? { ...f, type: "opening" } : f));
  }, [open, startOpening]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape" && !isImeComposing(e) && !document.querySelector("dialog[open]")) onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const publish = (d: PortfolioData) => client.setQueryData(queryKeys.own.any("portfolio", method), d);
  // 挂了模式以后交易记录的对账、持仓的卖法跟着重取
  const refreshLinked = () => { for (const k of ["journal", "mode-holdings"]) void client.invalidateQueries({ queryKey: queryKeys.own.any(k) }); };
  const addTrade = async () => {
    setSaving(true); setErr(null);
    try {
      const linked = form.type === "buy" && modeId ? modeId : null;
      const d = await api.addTrade(form, method, linked);
      setForm(emptyTradeForm(form.type));
      publish(d);
      if (linked) refreshLinked();
      onSaved?.(d);
    } catch (e) {
      // 已经写进台账、只是重读失败：照样清表单，别让人再点一次记成两笔
      if (e instanceof ApiError && e.code === SAVED_REFRESH_FAILED) setForm(emptyTradeForm(form.type));
      setErr(e instanceof ApiError ? e.message : "记录失败");
    } finally {
      setSaving(false);
    }
  };
  const fields = FIELDS_OF[form.type];

  return <>
    <div className="ms-drawer-scrim" hidden={!open} onClick={onClose} />
    <aside id="trade-entry" className="ms-drawer" hidden={!open} role="dialog" aria-label="记一笔 / 导入成交单" aria-modal={open ? "true" : undefined}>
      <div className="ms-drawer-head">
        <SegmentedToggle label="记一笔还是导入" value={pane} onChange={onPane} options={ENTRY_PANES.map((p) => ({ key: p.key, label: p.label }))} />
        <span className="mr-auto" />
        <button type="button" className="ms-drawer-close" onClick={onClose} aria-label="关闭"><X size={15} /></button>
      </div>
      <div className="ms-drawer-body">
        {pane === "record" && <div className="grid gap-4">
          {err && <p role="alert" className="flex items-center gap-2 text-sm alert-error"><AlertCircle className="h-4 w-4 shrink-0" /> {err}</p>}
          <GlassCard className="mb-4">
            <h3 className="mb-3 text-body font-semibold text-1">记一笔</h3>
            <div className="mb-3 flex flex-wrap gap-1.5" role="radiogroup" aria-label="流水类型">
              {TRADE_TYPES.map((t) => (
                <button key={t} type="button" role="radio" aria-checked={form.type === t} onClick={() => set({ type: t })}
                  className={cn("rounded-lg border px-3 py-1.5 text-sm", form.type === t ? "border-line-strong bg-selected text-1" : "border-border text-muted-foreground hover:text-foreground")}>
                  {TRADE_TYPE_LABELS[t]}
                </button>
              ))}
            </div>
            <FormToolbar>
              <FormField label="代码 / 名称 / 拼音">
                <SymbolSearch value={form.symbol} onChange={(v) => set({ symbol: v })} onPick={(m) => { if (!form.name.trim()) set({ name: m.name }); }}
                  placeholder="600519 / 腾讯 / AAPL" ariaLabel="股票代码" className="w-56" />
              </FormField>
              <FormField label="日期">
                <div className="flex gap-1">
                  <input aria-label="流水日期" value={form.date} onChange={(e) => set({ date: e.target.value })} placeholder="YYYY-MM-DD" maxLength={10} className={cn(INPUT, "w-36")} />
                  <input type="date" aria-label="用日历选择日期" title="用日历选择日期"
                    value={/^\d{4}-\d{2}-\d{2}$/.test(form.date) ? form.date : ""} onChange={(e) => set({ date: e.target.value })}
                    className="h-8 w-10 rounded border border-line-strong bg-3 p-2 text-transparent outline-none focus:border-accent" />
                </div>
              </FormField>
              {fields.map((k) => {
                const [label, ph] = FIELD_LABEL[form.type][k]!;
                return (
                  <FormField key={k} label={label}>
                    <input aria-label={label} value={form[k]} onChange={(e) => set({ [k]: e.target.value } as Partial<TradeForm>)} placeholder={ph} className={cn(INPUT, "w-32")}
                      style={hide && PRIVATE_FIELDS.has(k) ? SECRET_INPUT : undefined} autoComplete="off" />
                  </FormField>
                );
              })}
              {form.type === "buy" && modes.length > 0 && <ModePick modes={modes} value={modeId} onChange={setModePick} label="挂到哪个模式" />}
              <FormField label="名称（选填）">
                <input aria-label="公司名称" value={form.name} onChange={(e) => set({ name: e.target.value })} maxLength={40} placeholder="便于查找" className={cn(INPUT, "block w-32")} />
              </FormField>
              <FormActions>
                <Button variant="primary" icon={<Plus />} loading={saving} onClick={addTrade}>记录</Button>
              </FormActions>
            </FormToolbar>
            <label className="mt-3 block text-xs text-muted-foreground">备注（选填）
              <input aria-label="流水备注" value={form.note} onChange={(e) => set({ note: e.target.value })} maxLength={1000}
                placeholder="当时的判断、要留意什么…" className={cn(INPUT, "mt-1 block w-full")} />
            </label>
            <p className="mt-2 text-micro text-3">{TYPE_HINT[form.type]} 支持 A 股、港股和美股；A 股股票的买卖同时进交易记录，挂了模式的买入自动核对在不在规矩内。只记已经发生的交易，不下单。</p>
          </GlassCard>
        </div>}
        {pane === "import" && <div className="grid gap-4">
          {importNote}
          {modes.length > 0 && <FormToolbar><ModePick modes={modes} value={importModeId} onChange={setImportMode} label="导入的买入挂到哪个模式" /></FormToolbar>}
          {tagNote && <p role="status" className="text-caption text-3">{tagNote}</p>}
          <TradeCsvImport inline method={method} hide={hide} onInputChange={onImportInput} onDone={(d, r) => {
            setErr(null); setTagNote(null); publish(d); onImported(d, r);
            if (importModeId && r.ids.length) void tagImported(r.ids, importModeId).then((note) => { setTagNote(note); refreshLinked(); });
          }} />
          <PositionImport hide={hide} existingCodes={existingCodes} onFill={(values) => {
            setForm({ ...emptyTradeForm("opening"), symbol: values.symbol, shares: values.shares, price: values.cost });
            onPane("record");
          }} />
        </div>}
      </div>
    </aside>
  </>;
}

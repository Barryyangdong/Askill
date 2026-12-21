import { useEffect, useRef, useState, type CSSProperties } from "react";
import { ChevronDown, ChevronUp, FileUp, Loader2, Table2 } from "lucide-react";

import { ImportSteps } from "./ImportSteps";
import { Button } from "@/components/ui/Button";
import { GlassCard } from "@/components/ui/GlassCard";
import { api, ApiError, SAVED_REFRESH_FAILED, type PortfolioData } from "@/lib/api";
import { backend } from "@/lib/backend";
import { TRADE_TYPE_LABELS, tradeDetail, type CostMethod, type ImportPreviewRow, type Trade, type TradeIssue, type TradeType } from "@/lib/holdings";
import { hideIf, maskPrivateText } from "@/lib/privacy";
import { CSV_MAX_ROWS, TRADE_CSV_TEMPLATE, parseTradeCsv, type CsvRow } from "@/lib/tradeCsv";
import { readTradeFiles, tradePeriod, TRADE_MAX_FILES, type TradeBatch } from "@/lib/tradeFiles";
import { cn } from "@/lib/utils";
import { isJournalSymbol } from "@/lib/marketSymbol";

/** 后端请求体上限 256KB,留点余量:超了提示分几份,不让请求半路被拒 */
const MAX_BODY_BYTES = 240 * 1024;
const TOO_BIG = "这份表格太大，一次传不过去：请分成几份导入";
const tooBig = (body: unknown) => new TextEncoder().encode(JSON.stringify(body)).length > MAX_BODY_BYTES;

export interface TradeImportDone { imported: number; backup: string; ids: string[] }

const msg = (e: unknown, fallback: string) => (e instanceof ApiError || e instanceof Error ? e.message : fallback);

/** 预览列表里的数字说明(与流水列表同一种写法) */
const detailOf = (r: Record<string, unknown>) => {
  const n = (v: unknown) => (typeof v === "number" ? v : null);
  return tradeDetail({ type: String(r.type), shares: n(r.shares), price: n(r.price), fee: n(r.fee), amount: n(r.amount), ratio: n(r.ratio) } as Trade);
};

/**
 * 能导入的行:只认和**当前勾选**对得上的那份预览。勾选刚变、按新勾选重算的预览还没回来(或没算成)时一笔都不导,
 * 否则会按旧预览把「卖出超过持有」这种行写进去(第四轮审计 C5)。
 */
export function importableRows(valid: CsvRow[], preview: ImportPreviewRow[] | null, previewFor: string | null, selected: boolean[]): CsvRow[] {
  if (!preview || previewFor !== selected.join(",")) return [];
  return valid.filter((_, i) => selected[i] && preview[i]?.problem === null);
}

function destination(row: CsvRow, preview: ImportPreviewRow) {
  if (preview.skip_reason) return "仅留流水";
  return isJournalSymbol(String(row.record?.symbol)) ? "持仓与日志" : "仅持仓";
}

/** 只把已核对且勾选的行计入去向。持仓重放会跳过的行只留流水。 */
export function ImportRoutes({ checked, hasInput = false }: {
  hasInput?: boolean;
  checked: { row: CsvRow; preview: ImportPreviewRow }[] | null;
}) {
  const totals = { "持仓与日志": 0, "仅持仓": 0, "仅留流水": 0 };
  for (const { row, preview } of checked ?? []) totals[destination(row, preview)]++;
  const routes = [
    ["持仓与日志", "A 股股票"],
    ["仅持仓", "ETF、债券及港美股"],
    ["仅留流水", "不参与计算"],
  ] as const;
  return (
    <section role="status" aria-label="成交去向" className="rounded-lg border border-line bg-layer/40 p-2 text-caption">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-1 px-1 text-2">
        <strong>{checked ? "已选 " + checked.length + " 笔" : "成交去向"}</strong>
        <ImportSteps steps={["选择表格", "核对勾选", "确认导入"]} active={checked?.length ? 2 : hasInput ? 1 : 0} />
      </div>
      <dl className="grid grid-cols-3 divide-x divide-line">
        {routes.map(([label, hint]) => (
          <div key={label} className="text-center">
            <dt className="text-1">{label}</dt>
            <dd className="mt-1 text-micro text-3">
              {checked ? <span className={cn("num text-base font-semibold", totals[label] > 0 && (label === "仅留流水" ? "text-warn" : "text-accent"))}>{totals[label]}</span> : hint}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

/** 从表格导入多笔流水:本机解析 → 后端预览(不写)→ 勾选 → 一次写进去(先备份) */
export function TradeCsvImport({ method, hide, onDone, onInputChange, inline = false }: { method: CostMethod; hide: boolean; inline?: boolean; onInputChange?: () => void; onDone: (data: PortfolioData, r: TradeImportDone) => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [parsed, setParsed] = useState<TradeBatch | null>(null);
  const [dragging, setDragging] = useState(false);
  const [reading, setReading] = useState(false);
  const [preview, setPreview] = useState<ImportPreviewRow[] | null>(null);
  // 这份预览是按哪种勾选算的(勾选用逗号连起来);和当前勾选对不上就不能导入
  const [previewFor, setPreviewFor] = useState<string | null>(null);
  const [selected, setSelected] = useState<boolean[]>([]);
  // 已记的流水里,按现在的勾选写进去以后会变成算不了的
  const [existingIssues, setExistingIssues] = useState<TradeIssue[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ctl = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => () => { ctl.current?.abort(); if (timer.current) clearTimeout(timer.current); }, []);

  const p = (t: string) => hideIf(hide, t);
  const show = (t: string) => (hide ? maskPrivateText(t) : t);
  // 能交给后端的行(本机检查通过的);预览、勾选都和它一一对应
  const valid: CsvRow[] = parsed?.ok ? parsed.rows.filter((r) => r.record !== null) : [];
  const records = valid.map((r) => r.record!);

  const reset = () => {
    ctl.current?.abort(); if (timer.current) clearTimeout(timer.current);
    setParsed(null); setPreview(null); setPreviewFor(null); setSelected([]); setExistingIssues([]); setError("");
  };

  /** quiet:失败时不改提示(导入失败后的重新预览,不能把导入失败的原因冲掉) */
  const ask = async (sel: boolean[] | undefined, recs: Record<string, unknown>[], quiet = false) => {
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    try {
      const r = await backend.holdingsImportPreview(recs, sel, c.signal);
      if (c.signal.aborted) return null;
      setPreview(r.preview);
      // 没给勾选时后端按默认勾(数据对、且不和已记的重复),和 check() 设的默认勾选一致
      setPreviewFor((sel ?? r.preview.map((x) => x.problem === null && x.duplicate !== "existing")).join(","));
      setExistingIssues(r.existing_issues ?? []);
      return r.preview;
    } catch (e) {
      if (!c.signal.aborted && !quiet) setError(msg(e, "预览失败，请重试"));
      return null;
    }
  };

  const check = async (r: TradeBatch) => {
    reset();
    setParsed(r);
    if (!r.ok) return;
    const candidates = r.rows.filter(row => row.record !== null);
    const recs = candidates.map(row => row.record!);
    if (!recs.length) { if (!r.rows.length) setError("未找到成交明细，请检查表头下方是否有数据。"); return; }
    // 预览也走同一个请求体上限:超了先说分几份,不让请求半路被拒
    if (tooBig({ action: "import_preview", rows: recs, selected: recs.map(() => true) })) { setError(TOO_BIG); return; }
    setBusy(true);
    const pv = await ask(undefined, recs);
    if (pv) {
      // 同价同量可能是多次成交。只有编号和明细也一致时才默认去掉后续行，按新勾选重算持仓。
      const original = pv.map(x => x.problem === null && x.duplicate !== "existing");
      const next = original.map((ok, i) => ok && !candidates[i]?.sameFillLine);
      setSelected(next);
      if (next.some((v, i) => v !== original[i])) await ask(next, recs);
    }
    setBusy(false);
  };

  const toggle = (i: number) => {
    const next = selected.map((v, k) => (k === i ? !v : v));
    setSelected(next);
    setError("");
    // 勾选变了,「卖出超过持有」要按新的勾选重算;连点几下只问最后一次
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => { void ask(next, records); }, 250);
  };

  const changeInput = (value: string) => {
    onInputChange?.();
    reset();
    setText(value);
  };

  const pickFiles = async (files: File[]) => {
    if (busy || reading || !files.length) return;
    changeInput("");
    const c = new AbortController();
    ctl.current = c;
    setReading(true);
    try {
      const batch = await readTradeFiles(files, c.signal);
      if (!c.signal.aborted) await check(batch);
    } catch {
      setError("表格读取失败，请重新选择文件或复制粘贴。");
    } finally {
      setReading(false);
    }
  };

  const locked = busy || reading;
  const fileCount = parsed?.ok ? parsed.fileCount ?? 0 : 0;
  const period = parsed?.ok ? tradePeriod(parsed.rows) : null;
  const lineLabel = (row: { line: number; fileNumber?: number }) =>
    fileCount > 1 ? row.fileNumber + "·" + row.line : String(row.line);

  const chosen = importableRows(valid, preview, previewFor, selected);
  const rechecking = preview !== null && previewFor !== selected.join(",");
  const skipped = preview && !rechecking ? preview.filter((x, i) => selected[i] && x.problem === null && x.skip_reason).length : 0;

  const importNow = async () => {
    const rows = chosen.map((r) => r.record!);
    if (!rows.length) return;
    if (tooBig({ action: "import", rows, method })) { setError(TOO_BIG); return; }
    setBusy(true); setError("");
    try {
      const r = await api.importTrades(rows, method);
      onDone(r.data, r.imported);
      setText(""); reset(); setOpen(false);
    } catch (e) {
      // 明确已经写进去、只是重读持仓失败：清掉这份表格，只提示刷新（重新预览分不出「本来就重复、用户主动勾的」那几行）
      if (e instanceof ApiError && e.code === SAVED_REFRESH_FAILED) { setText(""); reset(); setError(e.message); return; }
      setError(msg(e, "导入失败，请重试"));
      // 可能已经写进去、只是回包没收到(超时、断网):重新预览,已经在台账里的标成「和已记的一样」并取消勾选,免得再导一次记重
      const was = preview;
      setPreviewFor(null);
      const pv = await ask(selected, records, true);
      if (pv) {
        const next = selected.map((v, i) => v && !(pv[i]?.duplicate === "existing" && was?.[i]?.duplicate !== "existing"));
        if (next.some((v, i) => v !== selected[i])) { setSelected(next); await ask(next, records, true); }
      }
    } finally {
      setBusy(false);
    }
  };

  const status = (r: CsvRow, i: number): { text: string; tone: "bad" | "warn" | "ok" } => {
    if (r.error) return { text: r.error, tone: "bad" };
    const v = preview?.[i];
    if (!v) return { text: "", tone: "ok" };
    if (rechecking) return { text: error ? "待重新核对" : "核对中…", tone: "warn" };
    if (v.problem) return { text: v.problem, tone: "bad" };
    if (v.duplicate === "existing") return { text: "和已记的一笔完全一样，默认不导入（确实是另一笔就勾上）", tone: "warn" };
    if (selected[i] && v.skip_reason) return { text: `写进去后这笔不参与计算：${v.skip_reason}`, tone: "warn" };
    if (r.sameFillLine) return { text: `成交编号和明细与原表第 ${r.sameFillLine} 行相同，默认不选，请核对。`, tone: "warn" };
    if (v.duplicate === "table") return { text: `和第 ${lineLabel(valid[v.duplicate_of ?? 0]!)} 行一样（是两笔就都勾上）`, tone: "warn" };
    return { text: selected[i] ? "可以导入" : "不导入", tone: "ok" };
  };

  // 隐私模式下输入框里的原文(股数、价格)也遮掉
  const secret: CSSProperties | undefined = hide ? ({ WebkitTextSecurity: "disc" } as CSSProperties) : undefined;
  const allRows = parsed?.ok ? parsed.rows : [];
  const missingFee = chosen.some(({ record: r }) => r && (r.type === "buy" || r.type === "sell") && r.fee == null && isJournalSymbol(String(r.symbol)));
  const missingPosition = preview?.some((row, i) => selected[i] && row.skip_reason && valid[i]?.record?.type === "sell");
  const hasFileCheck = parsed?.ok && fileCount > 0;
  const indexOf = new Map(valid.map((r, i) => [r, i]));
  const bad = allRows.filter((r) => r.error).length + (preview ?? []).filter((x) => x.problem).length;
  const dupExisting = (preview ?? []).filter((x) => x.duplicate === "existing").length;
  const checked = preview && !rechecking ? chosen.map(row => ({ row, preview: preview[indexOf.get(row)!]! })) : null;
  const targets = new Map(checked?.map(({ row, preview: match }) => [row, destination(row, match)]));

  return (
    <GlassCard className={cn("mb-4 min-w-0", inline && "!border-0 !shadow-none")}>
      {inline ? <p className="text-caption leading-relaxed text-2">在本机解析，不发给 AI；写进去之前先备份</p> : <button onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center gap-2 text-left">
        <Table2 className="h-4 w-4 shrink-0 text-3" />
        <span>
          <strong className="block text-sm font-semibold">批量导入成交单 · Excel、CSV 或粘贴</strong>
          <span className="text-xs text-muted-foreground">在本机解析，不发给 AI；写进去之前先备份</span>
        </span>
        {open ? <ChevronUp className="ml-auto h-4 w-4 text-muted-foreground" /> : <ChevronDown className="ml-auto h-4 w-4 text-muted-foreground" />}
      </button>}
      {(inline || open) && (
        <div className="mt-3 min-w-0 space-y-3 break-words">
          <ImportRoutes checked={checked} hasInput={Boolean(text.trim()) || !!parsed} />
          <details className="text-caption leading-5 text-2">
            <summary className="cursor-pointer font-medium text-1">同花顺怎么导出成交单？</summary>
            <ol className="mt-2 list-decimal space-y-1 pl-5">
              <li>在电脑端登录交易账户，打开「查询」里的「交割单」或「历史成交」。请选择实际成交明细，避开委托和汇总表。</li>
              <li>选好日期后查询，右键选择「保存」或「输出到 Excel」。若查询跨度受限，按不重叠的日期分段导出。</li>
              <li>把同一账户的文件一起拖到下方。没有导出入口时，也可以在开户券商的交易软件里找交割单。</li>
            </ol>
          </details>
          <input ref={fileRef} type="file" multiple accept=".xlsx,.xls,.csv,.tsv,.txt" className="hidden" aria-label="选择成交单文件"
            onChange={e => { void pickFiles(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
          {hasFileCheck ? (
            <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
              <strong>{fileCount} 份成交单{period && <> · {period.from} 至 {period.to}</>}</strong>
              <button disabled={locked} className="text-2 underline underline-offset-2" onClick={() => changeInput("")}>重新选择或粘贴</button>
            </div>
          ) : (
            <button type="button" aria-disabled={locked} onClick={() => { if (!locked) fileRef.current?.click(); }}
              onDragOver={e => { e.preventDefault(); if (!locked) setDragging(true); }} onDragLeave={() => setDragging(false)}
              onDrop={e => { e.preventDefault(); setDragging(false); void pickFiles(Array.from(e.dataTransfer.files)); }}
              className={cn("flex w-full flex-col items-center gap-1 rounded-lg border border-dashed px-3 py-4 text-center text-caption",
                dragging ? "border-accent bg-selected" : "border-line-strong bg-layer/40 hover:border-accent hover:bg-layer")}>
              <span className="flex items-center gap-2 font-semibold text-body text-1">
                {reading ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileUp className="h-4 w-4 text-accent" />}
                {reading ? "正在读取成交单…" : "选择或拖入 Excel、CSV 成交单"}
              </span>
              <span className="text-2">同一账户可多选，选好自动检查</span>
              <span className="text-micro text-3">XLS / XLSX / CSV / TSV / TXT<span className="max-sm:block"><span className="max-sm:hidden"> · </span>每份 ≤ 2 MB · 最多 {TRADE_MAX_FILES} 份，共 {CSV_MAX_ROWS} 行</span></span>
            </button>
          )}
          {!hasFileCheck && !reading && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-caption">
                <label htmlFor="trade-table-paste" className="text-2">或粘贴表格，保留表头</label>
                <button disabled={busy} onClick={() => changeInput(TRADE_CSV_TEMPLATE)} className="text-2 underline underline-offset-2">填入格式示例</button>
              </div>
              <textarea id="trade-table-paste" readOnly={busy} aria-label="表格内容" value={text} onChange={e => changeInput(e.target.value)}
                rows={3} spellCheck={false} style={secret}
                placeholder={"成交日期,买卖方向,证券代码,成交数量,成交价格,费用"}
                className="block w-full rounded border border-line-strong bg-3 px-2.5 py-1.5 font-mono text-caption text-1 outline-none placeholder:text-3 focus:border-accent" />
              <p className="text-micro text-3">A 股代码请保留六位。粘贴前请移除姓名、账号等个人信息。{hide && "隐私模式已遮挡输入内容和金额。"}</p>
            </>
          )}
          {(!hasFileCheck || !!error) && !reading && (
            <button onClick={() => void check(hasFileCheck ? parsed : parseTradeCsv(text))}
              disabled={busy || (!text.trim() && !hasFileCheck) || (rechecking && !error)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-selected px-4 py-2 text-caption font-medium text-1 hover:bg-layer disabled:opacity-50">
              {busy && !preview && <Loader2 className="h-4 w-4 animate-spin" />}{hasFileCheck ? "重新检查" : "检查粘贴内容"}
            </button>
          )}
          {error && <p role="alert" className="text-xs text-destructive err-icon">{show(error)}</p>}
          {parsed && !parsed.ok && <p role="alert" className="text-xs text-destructive err-icon">{show(parsed.error)}</p>}
          {parsed?.ok && (
            <>
              <p className="text-xs text-muted-foreground">
                {parsed.source === "broker" && "已识别券商成交明细 · "}共 {allRows.length} 行{bad > 0 && ` · ${bad} 行异常`}{dupExisting > 0 && ` · ${dupExisting} 行与已记流水重复，默认不选`}。
                {parsed.unused.length > 0 && <>以下列不写入流水：{hide ? "••••" : parsed.unused.join("、")}。</>}
              </p>
              {parsed.warnings?.map(w => <p key={w} className="text-caption text-2">{w}</p>)}
              {missingFee && <p className="text-caption text-2">部分 A 股成交未填费用，交易日志将按费率估算。</p>}
              {!rechecking && missingPosition && <p className="alert-warn text-caption">有卖出记录无法匹配持仓。请核对勾选，补齐更早的买入、送转或期初持仓，再检查盈亏。</p>}
              <div className="max-h-80 overflow-auto rounded-lg border border-border/50">
                <table className="w-full text-xs max-sm:block">
                  <thead className="sticky top-0 bg-2 text-3 max-sm:sr-only">
                    <tr className="text-left">
                      <th className="w-8 px-2 py-1.5"><span className="sr-only">导入</span></th>
                      <th className="px-2 py-1.5 font-normal">{fileCount > 1 ? "文件·行" : "行"}</th>
                      <th className="px-2 py-1.5 font-normal">日期</th>
                      <th className="px-2 py-1.5 font-normal">类型</th>
                      <th className="px-2 py-1.5 font-normal">代码</th>
                      <th className="px-2 py-1.5 font-normal">数量与价格</th>
                      <th className="px-2 py-1.5 font-normal">检查结果</th>
                    </tr>
                  </thead>
                  <tbody className="max-sm:block">
                    {allRows.map((r) => {
                      const i = indexOf.get(r) ?? -1;
                      const s = status(r, i);
                      const can = i >= 0 && preview?.[i]?.problem === null;
                      const target = targets.get(r);
                      return (
                        <tr key={lineLabel(r)} className="border-t border-border/30 align-top max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:py-1.5">
                          <td className="px-2 py-1.5">
                            {can && <input type="checkbox" className="max-sm:size-4" disabled={busy} checked={!!selected[i]} onChange={() => toggle(i)} aria-label={`导入第 ${lineLabel(r)} 行`} />}
                          </td>
                          <td className="px-2 py-1.5 whitespace-nowrap font-mono text-muted-foreground"><span className="sm:hidden">{fileCount > 1 ? "文件·行 " : "行 "}</span>{lineLabel(r)}</td>
                          <td className="whitespace-nowrap px-2 py-1.5 font-mono">{(r.record?.date as string | undefined) ?? r.cells.date}</td>
                          <td className="whitespace-nowrap px-2 py-1.5">{r.record ? TRADE_TYPE_LABELS[r.record.type as TradeType] : r.cells.type}</td>
                          <td className="whitespace-nowrap px-2 py-1.5"><span className="font-mono">{(r.record?.symbol as string | undefined) ?? r.cells.symbol}</span>{r.cells.name && <span className="ml-1 text-muted-foreground">{r.cells.name}</span>}</td>
                          <td className="whitespace-nowrap px-2 py-1.5 font-mono">{r.record ? p(detailOf(r.record)) : ""}</td>
                          <td className={cn("px-2 py-1.5 max-sm:w-full", s.tone === "bad" ? "text-destructive" : s.tone === "warn" ? "text-warning" : "text-muted-foreground")}>{target && <strong className="block whitespace-nowrap text-2 max-sm:mr-2 max-sm:inline">{target}</strong>}{show(s.text)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              {!rechecking && existingIssues.length > 0 && (
                <div role="alert" className="text-xs alert-warn">
                  <p>按现在的勾选写进去以后，已记的 {existingIssues.length} 笔会不参与计算（现在是能算的）：</p>
                  <ul className="mt-1 list-disc pl-5">
                    {existingIssues.slice(0, 10).map((x) => (
                      <li key={x.id}><span className="font-mono">{x.date}</span> {TRADE_TYPE_LABELS[x.type as TradeType] ?? x.type} <span className="font-mono">{x.symbol}</span>：{show(x.why)}</li>
                    ))}
                  </ul>
                  {existingIssues.length > 10 && <p>另有 {existingIssues.length - 10} 笔。</p>}
                  <p className="mt-1">多半是表格里有和已记的重复、或日期对不上的流水，核对后再导入。</p>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-3">
                <Button variant="primary" onClick={() => void importNow()} disabled={busy || chosen.length === 0} className="max-sm:min-h-11">
                  {busy && preview ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{rechecking ? error ? "等待核对" : "核对中…" : "导入选中的 " + chosen.length + " 笔"}
                </Button>
                <span className="text-micro text-muted-foreground">
                  {rechecking ? (error ? "请重新核对后再导入。" : "正在按新的勾选重新核对，核对完才能导入。") : "先备份原流水，检查通过后整批写入。"}{skipped > 0 && `有 ${skipped} 笔写进去后不参与计算（原因见上），确认无误再导入。`}
                </span>
              </div>
            </>
          )}
        </div>
      )}
    </GlassCard>
  );
}

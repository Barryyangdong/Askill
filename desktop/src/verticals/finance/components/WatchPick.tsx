/**
 * 当场挑自选：搜到就加，加了马上存下，不用先离开正在看的页面。市场资讯「我的票」空着时用。
 *
 * 也能粘贴一串（从行情软件里复制的几行、一串代码或名称）：只加对得准的，认不出的写出来，不替人猜。
 * 不摆任何「可以加这几只」的名单：能一键加的只有自己最近看过的。
 */
import { useState, type ClipboardEvent } from "react";
import { Plus } from "lucide-react";

import { SymbolSearch } from "@/components/SymbolSearch";
import { normalizeMarketSymbol } from "@/lib/marketSymbol";
import { useRecents } from "@/lib/recents";
import { splitTokens, type SearchReply } from "@/lib/symbolSearch";
import { suggestOnce } from "@/lib/useSymbolSuggest";
import { addWatchBatch, loadWatch } from "@/lib/watchlist";
import "./watchPick.css";

export interface PickedStock { symbol: string; name: string }
const RECENT_MAX = 6;
const A_SHARE = /^\d{6}$/;
/** 「万科A」和名单里的「万  科Ａ」是同一只 */
const tidy = (s: string) => s.normalize("NFKC").replace(/\s/g, "").toLowerCase();

/** 「茅台、宁德时代 等 7 只」 */
export function namesText(list: readonly PickedStock[]): string {
  const names = list.slice(0, 4).map((x) => x.name || x.symbol).join("、");
  return list.length > 4 ? `${names} 等 ${list.length} 只` : names;
}

/** 括号也算隔开：「贵州茅台(600519)」 */
const split = (raw: string) => splitTokens(raw.replace(/[()（）[\]【】]/g, " "));
const codeOf = (t: string) => { const c = normalizeMarketSymbol(t); return c && A_SHARE.test(c) ? c : null; };
const NUMBER = /^[+\-−]?[\d.]+(?:%|万手|万亿|万|亿|手|股)?$/;
/** 价格、涨跌幅：一行里有它，就是从行情软件里复制的一行 */
const isRow = (ts: readonly string[]) => ts.some((t) => NUMBER.test(t) && /[.%]/.test(t));

/**
 * 从一串文字里挑出要认的那几个：代码、名称都行。
 * 行情软件里的一行只取一只（后面的成交量也可能是六位数）；有这种行时，没有代码的那行是表头，跳过。
 * 代码和名称成对出现的，认代码就够了。
 */
export function wordsOf(raw: string): string[] {
  const lines = raw.split(/[\r\n]+/).map(split).filter((ts) => ts.length);
  const table = lines.some((ts) => ts.length > 1 && isRow(ts));
  return [...new Set(lines.flatMap((ts) => {
    const codes: string[] = [], names: string[] = [], others: string[] = [];
    for (const t of ts) {
      const code = codeOf(t);
      if (code) codes.push(code);
      // 0 开头的五位数是港股代码，留着好写明没认出；别的数字不管
      else if (NUMBER.test(t)) { if (/^0\d{4}$/.test(t)) others.push(t); }
      else (/\p{Script=Han}/u.test(t) ? names : others).push(t);
    }
    if (isRow(ts)) return [...codes, ...names, ...others].slice(0, 1);
    if (table && !codes.length) return [];
    return [...codes, ...(codes.length >= names.length ? [] : names), ...others];
  }))];
}

/** 一次最多认这么多；没有本机名单时要逐个联网核对，每次只放这么几个 */
const READ_MAX = 200, READ_AT_ONCE = 8;

/** 认一串粘贴进来的文字。代码、名称要和名单里完全一致才算，相近的不算；`over` = 超出一次能认的有几个 */
export async function readPasted(raw: string, look: (q: string) => Promise<SearchReply> = (q) => suggestOnce(q, { markets: ["CN"] })): Promise<{ found: PickedStock[]; missed: string[]; over: number }> {
  const all = wordsOf(raw), words = all.slice(0, READ_MAX);
  const found: PickedStock[] = [], missed: string[] = [];
  for (let i = 0; i < words.length; i += READ_AT_ONCE) {
    const part = words.slice(i, i + READ_AT_ONCE);
    const replies = await Promise.all(part.map((q) => look(q).catch((): SearchReply => ({ ok: false, error: "" }))));
    part.forEach((q, k) => {
      const reply = replies[k]!;
      const hit = reply.ok ? reply.matches.find((m) => m.symbol === q || tidy(m.name) === tidy(q)) : undefined;
      if (!hit) missed.push(q);
      else if (!found.some((x) => x.symbol === hit.symbol)) found.push({ symbol: hit.symbol, name: hit.name });
    });
  }
  return { found, missed, over: all.length - words.length };
}

/** 没认出的写出来 */
export function missedText(found: number, missed: readonly string[], over = 0): string {
  const rest = !missed.length ? "" : missed.length === 1 && !found ? `没找到「${missed[0]}」。`
    : `没认出：${missed.slice(0, 4).join("、")}${missed.length > 4 ? ` 等 ${missed.length} 个` : ""}，可以单独搜一下。`;
  return `${rest}${over ? `一次最多认 ${READ_MAX} 只，后面的请再粘贴一次。` : ""}`;
}

/** onChange：加上以后，给现在全部的自选代码 */
export function WatchPick({ onChange }: { onChange?: (codes: string[]) => void }) {
  const [text, setText] = useState("");
  const [codes, setCodes] = useState(loadWatch);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const recents = useRecents();
  const seen = recents.filter((r) => r.kind === "stock" && A_SHARE.test(r.id) && !codes.includes(r.id)).slice(0, RECENT_MAX);

  const add = async (list: PickedStock[], rest = "") => {
    const fresh = list.filter((x) => !codes.includes(x.symbol));
    if (!fresh.length) { setNote(rest || `${namesText(list)} 已经在自选里了。`); return; }
    setBusy(true);
    try {
      await addWatchBatch(fresh.map((x) => x.symbol));
      const now = loadWatch();
      setCodes(now); setNote(`已加 ${namesText(fresh)}。${rest}`); onChange?.(now);
    } catch (e) { setNote(`没有存上：${e instanceof Error ? e.message : "请再试一次"}`); }
    finally { setBusy(false); }
  };
  const addText = async (raw: string) => {
    setBusy(true); setNote("正在核对…"); setText("");
    const { found, missed, over } = await readPasted(raw);
    setBusy(false);
    if (!found.length && !missed.length) setNote("没认出这一串。这里只收 A 股，代码、名称都行。");
    else await add(found, missedText(found.length, missed, over));
  };
  // 只有一只的照常进搜索框；一串的当场认
  const onPaste = (e: ClipboardEvent) => {
    const raw = e.clipboardData.getData("text");
    if (split(raw).length < 2) return;
    e.preventDefault();
    void addText(raw);
  };

  return <div className="wpk" onPaste={onPaste}>
    <SymbolSearch value={text} onChange={setText} markets={["CN"]} placeholder="股票代码、名称或拼音" ariaLabel="搜一只加进自选"
      onPick={(m) => { setText(""); void add([{ symbol: m.symbol, name: m.name }]); }} onEnter={() => { if (text.trim() && !busy) void addText(text); }} />
    <p role="status" className="wpk-note">{note}</p>
    {seen.length > 0 && <p className="wpk-row"><span>最近看过</span>
      {seen.map((r) => <button key={r.id} type="button" className="wpk-chip" disabled={busy} aria-label={`加自选 ${r.label}`} onClick={() => void add([{ symbol: r.id, name: r.label }])}><Plus aria-hidden />{r.label}</button>)}</p>}
  </div>;
}

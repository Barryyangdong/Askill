import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { Loader2, Search } from "lucide-react";

import { cn } from "@/lib/utils";
import { marketOfSymbol, type MarketCode } from "@/lib/marketSymbol";
import { directCode, MARKET_TAG, matchTag, type SymbolMatch } from "@/lib/symbolSearch";
import { useSymbolSuggest } from "@/lib/useSymbolSuggest";
import { isImeComposing } from "../../../core/lib/hotkeys";

/** 下拉最高 18rem；输入框下方不够这么高、上方更宽裕时往上弹 */
const DROP_MAX_PX = 288;

interface Props {
  value: string;
  onChange: (value: string) => void;
  /** 用户从下拉里选了一个（输入框会被换成规范代码） */
  onPick?: (m: SymbolMatch) => void;
  /** 下拉没开时按回车（页面原来的「回车开始」） */
  onEnter?: () => void;
  /** 只要某几个市场的候选，如多空辩论只支持 A 股 */
  markets?: MarketCode[];
  placeholder?: string;
  title?: string;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
}

/**
 * 全站共用的搜索框：代码、中文名、拼音（首字母、全拼都行）都能找（gzmt / maotai / 茅台 / 600519）。
 * A 股和场内基金在本机名单里当场匹配，不等网络；港股、美股由联网搜索随后补在后面（lib/useSymbolSuggest.ts）。
 * 搜不通时不挡路：照样可以直接输入代码，下面一行说明原因。
 */
export function SymbolSearch({ value, onChange, onPick, onEnter, markets, placeholder, title, disabled, className, ariaLabel }: Props) {
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const [picked, setPicked] = useState<SymbolMatch | null>(null);
  /** 只有输入框正拿着焦点才弹下拉:页面从链接带代码进来(没点输入框)时不弹,点进去再显示 */
  const focused = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<CSSProperties | null>(null);
  const listId = useId();
  const q = value.trim();
  // 刚选中的那一个不再找；清空也不找
  const searching = !!q && !(picked && picked.symbol === q);
  // 点进来过才取名单：这个框常年摆在页面上，没点进去就不必取
  const [touched, setTouched] = useState(false);
  const { matches, pending, error: remoteError } = useSymbolSuggest(value, { markets, enabled: searching, warm: touched });
  // 本机已经有候选时不转圈：联网只是在后面补港股、美股
  const loading = pending && !matches.length;
  const explicitCode = directCode(value);
  const canUseCode = !!explicitCode && (!markets?.length || markets.includes(marketOfSymbol(explicitCode)!));
  // 联网没搜成：有候选、或者输入本身就是能用的代码，就不必说
  const error = matches.length || canUseCode ? "" : remoteError;

  useEffect(() => {
    // 输入从外面变了（页面带代码进来、选中后换成规范代码）：从第一个候选选起，正拿着焦点才开下拉
    setHi(0);
    setOpen(searching && focused.current);
  }, [q, searching]);

  const pick = (m: SymbolMatch) => {
    setPicked(m);
    setOpen(false);
    onChange(m.symbol);
    onPick?.(m);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e)) return;   // 中文输入法选字时的回车不算
    if (open && matches.length) {
      if (e.key === "ArrowDown") { e.preventDefault(); setHi((i) => (i + 1) % matches.length); return; }
      if (e.key === "ArrowUp") { e.preventDefault(); setHi((i) => (i - 1 + matches.length) % matches.length); return; }
      if (e.key === "Enter") { e.preventDefault(); pick(matches[hi] ?? matches[0]!); return; }
    }
    if (e.key === "Escape") { if (open) e.preventDefault(); setOpen(false); return; }
    if (e.key === "Enter") { e.preventDefault(); onEnter?.(); }
  };

  const showName = picked && picked.symbol === value.trim() ? picked.name : "";
  // 「没找到」要等联网那一路也回了话、而且是搜成了没结果；搜不成的另有一行说明
  const empty = open && searching && !pending && !matches.length && !remoteError;
  const showList = open && matches.length > 0;

  // 🔴 下拉挂到 body 上、按输入框位置固定定位：卡片带毛玻璃（backdrop-filter）各自成层，
  //    下拉留在卡片里的话 z-index 再高也会被页面后面那张卡片盖住。
  useLayoutEffect(() => {
    if (!showList && !empty) { setPlace(null); return; }
    const update = () => {
      const r = box.current?.getBoundingClientRect();
      if (!r) return;
      const below = window.innerHeight - r.bottom;
      const up = below < DROP_MAX_PX && r.top > below;
      const width = Math.min(Math.max(288, r.width), document.documentElement.clientWidth - 16);
      const left = Math.max(8, Math.min(r.left, document.documentElement.clientWidth - width - 8));
      setPlace({
        position: "fixed", left, width,
        maxHeight: Math.max(0, Math.min(DROP_MAX_PX, (up ? r.top : below) - 8)),
        ...(up ? { bottom: window.innerHeight - r.top + 4 } : { top: r.bottom + 4 }),
      });
    };
    update();
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => { window.removeEventListener("scroll", update, true); window.removeEventListener("resize", update); };
  }, [showList, empty]);

  useEffect(() => {
    if (showList && place) document.getElementById(listId + "-" + hi)?.scrollIntoView({ block: "nearest" });
  }, [hi, showList, listId, !!place]);

  return (
    <div className={cn("symbol-search relative min-w-0 max-w-full", className)}>
      <div ref={box} className="relative">
        <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-3" />
        <input
          value={value}
          onChange={(e) => {
            const next = e.target.value.trim();
            onChange(e.target.value);
            if (picked && next !== picked.symbol) setPicked(null);
            // 和输入同一拍：下拉当场打开、从第一个候选选起（不等上面那个副作用）
            setHi(0);
            setOpen(!!next && !(picked && picked.symbol === next));
          }}
          onKeyDown={onKeyDown}
          onFocus={() => { focused.current = true; setTouched(true); if (searching) setOpen(true); }}
          onBlur={() => { focused.current = false; setOpen(false); }}
          placeholder={placeholder}
          title={title}
          disabled={disabled}
          aria-label={ariaLabel}
          role="combobox"
          aria-expanded={showList}
          aria-controls={showList ? listId : undefined}
          aria-activedescendant={showList ? listId + "-" + hi : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          className="w-full rounded border border-line-strong bg-selected py-2 pl-8 pr-8 font-mono text-sm outline-none focus:border-accent"
        />
        {loading && <Loader2 className="absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-muted-foreground" />}
      </div>
      {showName && <p className="symbol-search-feedback truncate text-muted-foreground" title={showName}>{showName}</p>}
      {error && !showList && <p role="status" className="symbol-search-feedback text-warn">{error}</p>}
      {showList && place && createPortal(
        <ul id={listId} role="listbox" style={place}
          className="z-50 max-h-72 overflow-auto floating p-1">
          {matches.map((m, i) => (
            <li key={m.symbol} id={listId + "-" + i} role="option" aria-selected={i === hi}
              onMouseDown={(e) => { e.preventDefault(); pick(m); }}
              onMouseEnter={() => setHi(i)}
              className={cn("flex cursor-pointer items-center gap-2 rounded px-2.5 py-1.5 text-sm", i === hi && "bg-muted/60")}>
              <span className="min-w-0 flex-1 truncate">{m.name}</span>
              <span className="font-mono text-caption text-3">{m.symbol}</span>
              <span className="w-12 shrink-0 text-right text-micro text-2">{matchTag(m)}</span>
            </li>
          ))}
        </ul>,
        box.current?.closest("dialog") ?? document.body,
      )}
      {empty && place && createPortal(
        <div style={place} className="z-50 floating px-3 py-2 text-caption text-3">
          {markets?.length ? `没找到${markets.map((m) => MARKET_TAG[m]).join(" / ")}里匹配的标的` : "没找到匹配的标的"}，也可以直接输入代码
        </div>,
        box.current?.closest("dialog") ?? document.body,
      )}
    </div>
  );
}

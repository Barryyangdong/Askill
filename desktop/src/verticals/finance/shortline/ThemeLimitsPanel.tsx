/**
 * 题材涨停：按涨停家数排前几个题材，一个题材一栏（和题材页同一份题材线）；栏头是题材名、涨停家数、跌停家数，栏里是已涨停的个股（按首封时间排）。
 * 栏里列不到的涨停股（题材里只有它自己一只、没写原因、排在后面的题材）都在下面「其余」里，带着各自的原因：写着涨停几只，就列得到几只。
 * 读数由后端算（watch_board.ts 的 themes 块，交易时段约 20 秒取一次）；栏数 3 / 5 / 8 记在本机浏览器。点个股打开全站个股抽屉。
 */
import { useState } from "react";
import { StockLink } from "@/components/StockLink";
import { Num } from "@/components/ui/Num";
import { Panel } from "@/components/ui/Panel";
import { SegmentedToggle } from "@/components/ui/SegmentedToggle";
import { useBoardExpanded } from "../review/panelVariant";
import { BoardFoot, BoardPending, BoardTip, type WatchBoard } from "./watchBoardBits";
import { ThemeTag } from "./watch/WatchData";
import { THEME_COLS, groupColumns, parseThemeCols, partsText, restStocks, sealText, themeView, type ThemeCols } from "./watchBoard";

export const THEMES_EVERY_SEC = 20;
export const THEME_ROWS = 8;
/** 「其余」先列几只 */
export const REST_ROWS = 15;
const REST = "其余";
const COLS_KEY = "Askill-watch-theme-cols";
const COL_OPTIONS = THEME_COLS.map(n => ({ key: String(n), label: `${n} 栏` }));

export const THEME_CALIBER = "题材按涨停原因归组，和题材页同一套分法：同一条线的几种写法并在一起（「人形机器人」「机器人概念」都归「机器人」，鼠标停在家数上能看到各几只），一只票在一个题材里只算一次。涨停池取东方财富，涨停原因取同花顺涨停揭秘（源站编辑归因，不是公司确认）。原因写了几个题材的票，在几个题材里各算一次，所以各栏家数相加会超过涨停总数。两只以上才单独成一栏；题材里只有它自己一只、还没写原因、排在后面题材里的票，都列在「其余」里，写着各自的原因。"
  + "栏按涨停家数从多到少排；收购、回购、业绩这类公司自己的事不算方向，排在题材后面。栏内个股按首封时间从早到晚排，写连板标记、此刻涨幅和首封时间；涨幅取自全市场扫描，没扫到的写「—」。"
  + "跌停家数只数「昨日因这个题材涨停、今天跌停」的票：今天跌停的票没有当日归因，别的跌停股不计；昨日的涨停原因没取到时写「—」，不写成 0。"
  + "不含北交所（源站的涨停原因不覆盖）。已经发生的市场现象，不是买卖建议。";

function readCols(): ThemeCols {
  try { return parseThemeCols(globalThis.localStorage?.getItem(COLS_KEY)); } catch { return parseThemeCols(null); }
}

/** picked：联动选中的题材（只有一只涨停也给它一栏）；first：联动选中的个股或成分股（在「其余」里排最前） */
export function ThemeLimitsPanel({ board, initialCols, picked = null, first = null }: { board: WatchBoard; initialCols?: ThemeCols; picked?: string | null; first?: ReadonlySet<string> | null }) {
  const [cols, setCols] = useState<ThemeCols>(() => initialCols ?? readCols());
  const [expanded, setExpanded] = useState<string[]>([]);
  const all = useBoardExpanded();
  const block = board.view?.themes ?? null;
  const data = block?.data ?? null;
  const tip = <BoardTip label="题材涨停的口径">{THEME_CALIBER}</BoardTip>;
  const pick = (key: string) => { const n = parseThemeCols(key); setCols(n); try { globalThis.localStorage?.setItem(COLS_KEY, String(n)); } catch { /* 存不了就只在这次打开期间生效 */ } };
  const actions = <span className="watch-board-actions"><SegmentedToggle value={String(cols)} options={COL_OPTIONS} onChange={pick} label="题材栏数" />{tip}</span>;
  if (!data) return <Panel title="题材涨停" actions={tip} dense><BoardPending board={board} block={block} what="题材涨停" /></Panel>;
  // 开盘头十分钟同花顺还没写涨停原因：先按板数分栏，写出来再换成题材
  const byBoards = !data.themes.length && data.by_boards?.length ? data.by_boards : null;
  const list = byBoards ?? (data.lite ? data.themes : groupColumns(data.themes, picked));
  const view = themeView(list, cols, THEME_ROWS, all ? list.map(t => t.tag) : expanded);
  const rest = byBoards || data.lite ? [] : restStocks(data, view, first);
  const restShown = all || expanded.includes(REST) || rest.length <= REST_ROWS + 1 ? rest : rest.slice(0, REST_ROWS);
  const unwritten = rest.filter(s => !s.reason).length;
  const later = byBoards ? [] : list.slice(cols), hidden = Math.max(data.groups ?? 0, list.length) - cols;
  return (
    <Panel title="题材涨停" dense actions={actions} className="watch-themes-panel"
      meta={<span className="num">{data.date} 涨停 {data.total_limit_up} 只 · 有涨停原因 {data.reason_covered} 只{!data.settled && " · 盘中未定稿"}</span>}>
      {byBoards && <p className="px-2 pb-1 text-caption text-3" role="status">{data.no_reason}先按板数排。</p>}
      {!view.length && !rest.length ? <p className="p-3 text-body text-3" role="status">{data.total_limit_up ? data.no_reason ?? "涨停的票都还没有涨停原因，分不了题材。" : "这一刻还没有涨停的票。"}</p> : view.length > 0 && (
        <div className="watch-themes" style={{ ["--cols" as string]: Math.min(cols, Math.max(view.length, 3)) }} role="group" aria-label={byBoards ? "按板数分栏" : "题材涨停分栏"}>
          {view.map(t => <section key={t.tag} className="watch-theme-col" aria-label={t.tag}>
            <header>
              <p className="truncate text-body font-semibold text-1" title={t.tag}>{byBoards ? t.tag : <ThemeTag tag={t.tag} className="watch-theme-pick" />}</p>
              <p className="num text-caption text-3" title={partsText(t)}>
                涨停 <span className="text-up">{t.limit_up}</span>
                {!byBoards && <><span className="mx-1" aria-hidden="true">·</span>跌停 {t.limit_down == null ? "—" : <span className={t.limit_down ? "text-down" : undefined}>{t.limit_down}</span>}</>}
                {!byBoards && t.highest >= 2 && <><span className="mx-1" aria-hidden="true">·</span>最高 {t.highest} 板</>}
              </p>
            </header>
            <ul>
              {t.shown.map(s => <li key={s.code} title={`${s.name} ${s.code} · ${s.label} · 首封 ${sealText(s.first_seal)}${s.broken_times ? ` · 开板 ${s.broken_times} 次` : ""}`}>
                <StockLink code={s.code} name={s.name} meta={{ boards: s.boards }} className="watch-theme-name" />
                {!byBoards && s.boards >= 2 && <span className="watch-theme-tag num">{s.boards}板</span>}
                <Num value={s.pct} unit="%" signed colorBy="sign" className="watch-theme-pct" />
                <span className="watch-theme-time num">{sealText(s.first_seal)}</span>
              </li>)}
            </ul>
            {t.rest > 0 && <button type="button" className="live-ladder-more-btn" onClick={() => setExpanded(list => [...list, t.tag])}>另有 <span className="num">{t.rest}</span> 只</button>}
            {t.rest === 0 && expanded.includes(t.tag) && t.stocks.length > THEME_ROWS + 1
              && <button type="button" className="live-ladder-more-btn" onClick={() => setExpanded(list => list.filter(x => x !== t.tag))}>收起</button>}
          </section>)}
        </div>
      )}
      {rest.length > 0 && <section className="watch-theme-rest" aria-label="其余涨停股">
        <header>
          <p className="text-body font-semibold text-1">其余 <span className="num">{rest.length}</span> 只</p>
          <p className="num text-caption text-3">{later.length ? `还有 ${hidden} 个题材没单独成栏：${later.map(t => `${t.tag} ${t.limit_up}`).join("、")}${hidden > later.length ? " 等" : ""}` : unwritten ? `其中 ${unwritten} 只${data.settled ? "没写" : "还没写"}涨停原因` : "涨停原因各不相同"}</p>
        </header>
        <ul>
          {restShown.map(s => <li key={s.code} title={`${s.name} ${s.code} · ${s.label} · ${s.reason || "没写涨停原因"} · 首封 ${sealText(s.first_seal)}${s.broken_times ? ` · 开板 ${s.broken_times} 次` : ""}`}>
            <StockLink code={s.code} name={s.name} meta={{ boards: s.boards }} className="watch-theme-name" />
            <span className="watch-rest-why">{s.boards >= 2 && <span className="watch-theme-tag num">{s.boards}板</span>}{s.reason || "没写原因"}</span>
            <Num value={s.pct} unit="%" signed colorBy="sign" className="watch-theme-pct" />
            <span className="watch-theme-time num">{sealText(s.first_seal)}</span>
          </li>)}
        </ul>
        {rest.length > restShown.length && <button type="button" className="live-ladder-more-btn" onClick={() => setExpanded(list => [...list, REST])}>另有 <span className="num">{rest.length - restShown.length}</span> 只</button>}
        {!all && expanded.includes(REST) && rest.length > REST_ROWS + 1 && <button type="button" className="live-ladder-more-btn" onClick={() => setExpanded(list => list.filter(x => x !== REST))}>收起</button>}
      </section>}
      <BoardFoot board={board} block={block} every={THEMES_EVERY_SEC} />
    </Panel>
  );
}

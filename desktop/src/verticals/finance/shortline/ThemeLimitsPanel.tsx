/**
 * 题材涨停：按涨停家数排前几个题材，一个题材一栏；栏头是题材名、涨停家数、跌停家数，栏里是已涨停的个股（按首封时间排）。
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
import { THEME_COLS, parseThemeCols, sealText, themeView, type ThemeCols } from "./watchBoard";

export const THEMES_EVERY_SEC = 20;
export const THEME_ROWS = 8;
const COLS_KEY = "Askill-watch-theme-cols";
const COL_OPTIONS = THEME_COLS.map(n => ({ key: String(n), label: `${n} 栏` }));

export const THEME_CALIBER = "题材按涨停原因归组：涨停池取东方财富，涨停原因取同花顺涨停揭秘（源站编辑归因，不是公司确认）。一只票有几个原因就在几个题材里各算一次，所以各栏家数相加会超过涨停总数；没有原因的票不进任何一栏。"
  + "栏按涨停家数从多到少排，家数相同的看最高板。栏内个股按首封时间从早到晚排，写连板标记、此刻涨幅和首封时间；涨幅取自全市场扫描，没扫到的写「—」。"
  + "跌停家数只数「昨日因这个原因涨停、今天跌停」的票：今天跌停的票没有当日归因，别的跌停股不计；昨日的涨停原因没取到时写「—」，不写成 0。"
  + "不含北交所（源站的涨停原因不覆盖）。已经发生的市场现象，不是买卖建议。";

function readCols(): ThemeCols {
  try { return parseThemeCols(globalThis.localStorage?.getItem(COLS_KEY)); } catch { return parseThemeCols(null); }
}

export function ThemeLimitsPanel({ board, initialCols }: { board: WatchBoard; initialCols?: ThemeCols }) {
  const [cols, setCols] = useState<ThemeCols>(() => initialCols ?? readCols());
  const [expanded, setExpanded] = useState<string[]>([]);
  const all = useBoardExpanded();
  const block = board.view?.themes ?? null;
  const data = block?.data ?? null;
  const tip = <BoardTip label="题材涨停的口径">{THEME_CALIBER}</BoardTip>;
  const pick = (key: string) => { const n = parseThemeCols(key); setCols(n); try { globalThis.localStorage?.setItem(COLS_KEY, String(n)); } catch { /* 存不了就只在这次打开期间生效 */ } };
  const actions = <span className="watch-board-actions"><SegmentedToggle value={String(cols)} options={COL_OPTIONS} onChange={pick} label="题材栏数" />{tip}</span>;
  if (!data) return <Panel title="题材涨停" actions={tip} dense><BoardPending board={board} block={block} what="题材涨停" /></Panel>;
  const view = themeView(data.themes, cols, THEME_ROWS, all ? data.themes.map(t => t.tag) : expanded);
  return (
    <Panel title="题材涨停" dense actions={actions} className="watch-themes-panel"
      meta={<span className="num">{data.date} 涨停 {data.total_limit_up} 只 · 有涨停原因 {data.reason_covered} 只{!data.settled && " · 盘中未定稿"}</span>}>
      {!view.length ? <p className="p-3 text-body text-3" role="status">{data.total_limit_up ? "涨停的票都还没有涨停原因，分不了题材。" : "这一刻还没有涨停的票。"}</p> : (
        <div className="watch-themes" style={{ ["--cols" as string]: cols }} role="group" aria-label="题材涨停分栏">
          {view.map(t => <section key={t.tag} className="watch-theme-col" aria-label={t.tag}>
            <header>
              <p className="truncate text-body font-semibold text-1" title={t.tag}><ThemeTag tag={t.tag} className="watch-theme-pick" /></p>
              <p className="num text-caption text-3">
                涨停 <span className="text-up">{t.limit_up}</span>
                <span className="mx-1" aria-hidden="true">·</span>
                跌停 {t.limit_down == null ? "—" : <span className={t.limit_down ? "text-down" : undefined}>{t.limit_down}</span>}
                {t.highest >= 2 && <><span className="mx-1" aria-hidden="true">·</span>最高 {t.highest} 板</>}
              </p>
            </header>
            <ul>
              {t.shown.map(s => <li key={s.code} title={`${s.name} ${s.code} · ${s.label} · 首封 ${sealText(s.first_seal)}${s.broken_times ? ` · 开板 ${s.broken_times} 次` : ""}`}>
                <StockLink code={s.code} name={s.name} meta={{ boards: s.boards }} className="watch-theme-name" />
                {s.boards >= 2 && <span className="watch-theme-tag num">{s.boards}板</span>}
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
      {data.themes.length > cols && <p className="watch-board-foot">另有 <span className="num">{data.themes.length - cols}</span> 个题材没列出：{data.themes.slice(cols).map(t => `${t.tag} ${t.limit_up}`).join("、")}</p>}
      <BoardFoot board={board} block={block} every={THEMES_EVERY_SEC} />
    </Panel>
  );
}

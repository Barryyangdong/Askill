/** 首屏那一句话的画法（规则在 ../dayLine.ts）：定性词加粗，读数跟在后面，题材名可点进题材页。电脑上连成一行，手机上一段一行。 */
import { Sparkles } from "lucide-react";
import { cn } from "@/lib/utils";
import { DAY_LINE_RULES, type DayLinePart } from "../dayLine";
import { InfoTip } from "../blocks/InfoTip";

const TONE = { up: "text-up", down: "text-down" } as const;

/** 读数里的题材名换成按钮：点了进题材页看这条线 */
function PartText({ part, onTheme }: { part: DayLinePart; onTheme?: (tag: string) => void }) {
  const tag = part.theme;
  const at = tag && onTheme ? part.text.indexOf(tag) : -1;
  if (!tag || !onTheme || at < 0) return <>{part.text}</>;
  return <>
    {part.text.slice(0, at)}
    <button type="button" className="day-line-theme" title={`看「${tag}」这条线`} onClick={() => onTheme(tag)}>{tag}</button>
    {part.text.slice(at + tag.length)}
  </>;
}

/**
 * 整句：页头下面常显的一行。
 * settling = 还有读数在路上：先按写满的高度占位，后到的半句不把下面的指标带往下挤。
 * onReview = 句尾的「AI 解读」：进 AI 解读那一页（点了只换页，写不写由用户在那一页决定）。
 */
export function DayLine({ parts, loading, settling = false, onTheme, onReview }: {
  parts: DayLinePart[]; loading: boolean; settling?: boolean; onTheme?: (tag: string) => void; onReview?: () => void;
}) {
  const hold = settling ? "" : undefined;
  if (!parts.length) {
    return <p className="day-line" aria-label="当日一句话" data-empty="" data-settling={loading ? hold : undefined}>{loading ? "正在取数…" : "这一天还没有可以连成一句话的读数"}</p>;
  }
  const last = parts.length - 1;
  return (
    <p className="day-line" aria-label="当日一句话" data-settling={hold}>
      {parts.map((p, i) => <span className="day-line-part" key={p.key}>
        {/* 分隔点画在这一段左边的空档里，样式把每一行开头的那个裁掉：换行后行首、行尾都不多出一个点 */}
        {i > 0 && <span className="day-line-sep" aria-hidden="true">·</span>}
        <b className={cn("day-line-lead", p.tone && TONE[p.tone])}>{p.lead}</b>
        {p.text && <span className="day-line-text num"><PartText part={p} onTheme={onTheme} /></span>}
        {i === last && <InfoTip label="这句话的规则">{DAY_LINE_RULES}</InfoTip>}
      </span>)}
      {onReview && <button type="button" className="day-line-more" onClick={onReview} title="让 AI 按情绪周期、主线、龙头、资金各讲一段，数字逐个核对">
        <Sparkles size={13} aria-hidden="true" />AI 解读
      </button>}
    </p>
  );
}

/** 吸顶条里的短版：只留有短写法的前三段 */
export function DayLineShort({ parts }: { parts: DayLinePart[] }) {
  const shown = parts.filter(p => p.short).slice(0, 3);
  return <>{shown.map((p, i) => <span key={p.key} className="whitespace-nowrap">
    <span className="num">{p.short}</span>
    {i < shown.length - 1 && <span className="feed-sep" aria-hidden="true">·</span>}
  </span>)}</>;
}

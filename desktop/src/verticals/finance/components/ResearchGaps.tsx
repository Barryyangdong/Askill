import { useQuery } from "@tanstack/react-query";
import { backend } from "../lib/backend";
import { queryKeys } from "../lib/query/keys";
import type { GapKind, ShareGap } from "../lib/shareCard";

/** 一次研究缺了哪几项：和分享卡读同一份合并好的缺口（后端 mergeGaps），做完的研究不会再变 */
export const researchGapsQuery = (runId: string) => ({
  queryKey: queryKeys.kb.any("run-gaps", runId),
  queryFn: async (): Promise<ShareGap[]> => (await backend.shareCard(runId)).gaps,
  staleTime: Infinity,
});

/** 按原因分开写。「算不了」不是没取到数：亏损公司没有市盈率，写在一起会让人以为数据坏了 */
const REASONS: { kinds: GapKind[]; title: string; why: string }[] = [
  { kinds: ["source_failed"], title: "没取到", why: "数据源当时没有给。" },
  { kinds: ["source_partial"], title: "数据不全", why: "数据源只给了一部分。" },
  { kinds: ["upstream_missing", "insufficient_periods"], title: "没有算", why: "前面要用的数缺了，或者历史期数不够。" },
  { kinds: ["upstream_not_meaningful"], title: "算不了", why: "利润或拿来比的基数是负数，按规则不算，不是没取到数。" },
  { kinds: ["not_supported_market"], title: "没有这项", why: "这个市场没有对应的数据。" },
];

/** 标了「资料不完整」的报告上面那一段：到底缺了什么 */
export function ResearchGaps({ runId }: { runId: string }) {
  const { data: gaps = [] } = useQuery(researchGapsQuery(runId));
  const rows = REASONS.map((r) => ({ ...r, items: gaps.filter((g) => r.kinds.includes(g.kind)) })).filter((r) => r.items.length);
  const skipped = gaps.filter((g) => g.kind === "optional_skipped").length;
  return <section aria-label="缺了什么" className="mb-4 text-body">
    <p className="text-1 warn-icon">这份报告标了「资料不完整」{rows.length ? "，缺的是这几项：" : "，缺了什么见报告里的「数据缺口」。"}</p>
    {rows.length > 0 && <dl className="mt-2 grid grid-cols-[4.5em_minmax(0,1fr)] gap-x-3 gap-y-2">
      {rows.map((r) => <div key={r.title} className="contents">
        <dt className="text-3">{r.title}</dt>
        <dd className="text-1">{r.items.map((g) => g.label).join("、")}<span className="block text-caption text-3">{r.why}</span></dd>
      </div>)}
    </dl>}
    {rows.length > 0 && <p className="mt-2 text-caption text-3">每一项的原因写在报告的「数据缺口」里。{skipped > 0 && `另有 ${skipped} 项扩展数据这次没取，不影响这个标记。`}</p>}
  </section>;
}

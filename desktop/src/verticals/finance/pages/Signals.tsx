import { useMemo, useState, type ReactNode } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { RefreshCw, Loader2, AlertCircle, History } from "lucide-react";
import { PageHeader } from "@/components/ui/PageHeader";
import { useAiPage } from "../../../core/ai/pageContext";
import { useArchiveThenRefresh } from "../../../core/data/useArchiveThenRefresh";
import { Panel } from "@/components/ui/Panel";
import { Tabs } from "@/components/ui/Tabs";
import { Button } from "@/components/ui/Button";
import { Disclaimer } from "@/components/ui/Disclaimer";
import { EChart } from "@/components/ui/EChart";
import { chartTokens } from "@/components/ui/echartsTheme";
import { useThemeVersion } from "@/components/ui/chartPalette";
import { InfoTip } from "../review/blocks/InfoTip";
import { api, type GpuRentData, type GpuSpot, type ForwardMonth } from "@/lib/api";

// 产业信号：每期从公开零鉴权数据源移植一个「一句话信号」小栏目，逐期在此添加。
const TABS = [
  { key: "gpu-rent", label: "GPU租金", desc: "近一年走势、现货中位价、远期资金预期" },
];

// 各型号折线颜色：按图表系列色（主文字色 / 琥珀 / 灰），红绿只表示涨跌
const GPU_ORDER = ["B200", "H100 SXM", "A100 SXM4"];
function gpuColor(gpu: string): string {
  const t = chartTokens();
  return [t.text1, t.warn, t.flat][GPU_ORDER.indexOf(gpu)] ?? t.text2;
}

/** 标题行里的内联图例：● 名称 */
function InlineLegend({ items }: { items: { name: string; color: string; dashed?: boolean }[] }) {
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption font-normal text-2">
      {items.map((it) => (
        <span key={it.name} className="inline-flex items-center gap-1.5">
          {it.dashed
            ? <span aria-hidden="true" className="inline-block w-3 border-t border-dashed" style={{ borderColor: it.color }} />
            : <span aria-hidden="true" className="status-dot" style={{ background: it.color }} />}
          {it.name}
        </span>
      ))}
    </span>
  );
}

/** 小节标题：13px 加粗 + 右侧元信息 */
function SectionHead({ title, meta, children }: { title: string; meta?: ReactNode; children?: ReactNode }) {
  return (
    <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1">
      <h4 className="text-body font-semibold text-1">{title}</h4>
      {children}
      {meta != null && <span className="ml-auto text-caption text-3">{meta}</span>}
    </div>
  );
}

// 数据是旧值回填（本轮抓取失败）时的提示徽标
function StaleBadge({ observedAt, fetchError }: { observedAt?: string | null; fetchError?: string }) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-xs bg-warn/10 px-1.5 py-0.5 text-micro text-warn"
      title={fetchError ? `本轮抓取失败：${fetchError}` : undefined}
    >
      <History className="h-3 w-3" strokeWidth={1.75} /> 本轮没取到，显示 {observedAt || "上次"} 的数据
    </span>
  );
}

function SpotCell({ g }: { g: GpuSpot }) {
  const head = (
    <dt className="flex items-center justify-between gap-2 text-micro text-2">
      <span className="inline-flex items-center gap-1.5">
        <span aria-hidden="true" className="status-dot" style={{ background: gpuColor(g.gpu) }} />{g.gpu}
      </span>
      {g.stale && <StaleBadge observedAt={g.observed_at} fetchError={g.fetch_error} />}
    </dt>
  );
  if (g.err) {
    return (
      <div className="metric-strip-cell">
        {head}
        <dd className="mt-1 flex items-start gap-1.5 text-caption text-2">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-error" strokeWidth={1.75} /> 没取到：{g.err}
        </dd>
      </div>
    );
  }
  if (g.unavailable) {
    return (
      <div className="metric-strip-cell">
        {head}
        <dd className="mt-1 text-body text-2">{g.note || "当前无在租报价"}</dd>
        <dd className="mt-0.5 text-caption text-3">这是市场状态，不是数据故障。</dd>
      </div>
    );
  }
  return (
    <div className="metric-strip-cell">
      {head}
      <dd className="mt-1 flex items-baseline gap-1.5">
        <span className="num text-metric font-semibold text-1">${g.median?.toFixed(2)}</span>
        <span className="text-caption text-3">/卡·时（中位）</span>
      </dd>
      <dd className="mt-0.5 text-caption text-3">
        {g.asof_ts != null && <span className="num">{new Date(g.asof_ts * 1000).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })} 观测</span>}
        {g.available_gpus != null && g.total_gpus != null && g.total_gpus > 0 && (
          <span className="num">{g.asof_ts != null && " · "}可租 {g.available_gpus} / 共 {g.total_gpus} 张，{Math.round((1 - g.available_gpus / g.total_gpus) * 100)}% 在租</span>
        )}
      </dd>
    </div>
  );
}

// 远期单月：一句话总结 + 概率分布柱图
function ForwardMonthPanel({ m }: { m: ForwardMonth }) {
  const im = m.implied_median;
  const impliedText = !im ? null
    : im.bound === "exact" ? `$${im.value.toFixed(2)}`
    : im.bound === "above" ? `高于 $${im.value}（最高档之上）`
    : `低于 $${im.value}（最低档之下）`;
  const mlIndex = m.distribution.findIndex((b) => b.label === m.most_likely.label);
  const themeVersion = useThemeVersion();

  const option = useMemo(() => {
    const t = chartTokens();
    return {
      grid: { left: 8, right: 8, top: 16, bottom: 8, containLabel: true },
      tooltip: { trigger: "axis" as const, valueFormatter: (v: unknown) => `${v}%` },
      xAxis: { type: "category" as const, data: m.distribution.map((b) => b.label), axisLabel: { rotate: 32 } },
      yAxis: { type: "value" as const, axisLabel: { formatter: "{value}%" } },
      series: [{
        name: "概率", type: "bar" as const, barMaxWidth: 28,
        data: m.distribution.map((b, i) => ({
          value: +(b.p * 100).toFixed(1),
          itemStyle: { color: i === mlIndex ? t.text1 : t.lineStrong },
        })),
      }],
    };
  }, [m, mlIndex, themeVersion]);

  return (
    <div>
      {/* 一句话总结：预期多少钱 + 概率多少 */}
      <p className="mb-2 text-body leading-6 text-2">
        市场对 <span className="num text-1">{m.month}</span> 月均租金（B200）的预期：
        {impliedText && <>中位约 <span className="num font-semibold text-1">{impliedText}</span>/卡·时，</>}
        最可能落在 <span className="num font-semibold text-1">{m.most_likely.label}</span>
        （概率 <span className="num font-semibold text-1">{(m.most_likely.p * 100).toFixed(0)}%</span>）。
        <InfoTip label="远期口径">按 Ornn 跨平台指数的整月平均结算，是「整月均价」，和上面「此刻」的现货挂单价口径不同，数值不能直接对比。</InfoTip>
      </p>
      <EChart option={option} height={220} />
      <p className="mt-1 text-caption text-3">
        {m.month} 月均租金落在各价位区间的预期概率 · <span className="num">{m.close_date}</span> 结算
      </p>
    </div>
  );
}

function GpuRentPanel() {
  const [activeMonth, setActiveMonth] = useState(0);

  // 打开先给存档、后台再刷（见 core/data/useArchiveThenRefresh）：
  // 这一页要拉一年曲线 + 三张卡的挂单数 + 十几个远期合约，干等好几十秒没有必要。
  const { data, err, loading, refreshing, staleNote, refresh } =
    useArchiveThenRefresh<GpuRentData>((r) => (r ? api.gpuRentRefresh() : api.gpuRent()), []);

  const hasData = !!data?.generated_at;
  const fw = data?.forward;
  const months = fw?.months || [];
  const month = months[Math.min(activeMonth, Math.max(months.length - 1, 0))];
  const histGpus = data?.history?.gpus || [];
  const histStale = histGpus.filter((g) => g.stale);
  // 主题切换后图表颜色跟着重算
  const themeVersion = useThemeVersion();

  // 主图：近一年三条日线。刻意不把 Kalshi 远期画进来——它按 Ornn 指数「整月平均」
  // 结算，与 Vast 日中位是两个市场两种口径，拼在一条线上会误导（实测就被看出"冲突"）。
  const drawn = useMemo(() => histGpus.filter((g) => g.points && g.points.length > 0), [histGpus]);
  const trendOption = useMemo(() => ({
    grid: { left: 8, right: 8, top: 12, bottom: 8, containLabel: true },
    tooltip: {
      trigger: "axis" as const,
      valueFormatter: (v: unknown) => (typeof v === "number" ? `$${v.toFixed(2)}` : `${v}`),
    },
    xAxis: { type: "time" as const },
    yAxis: { type: "value" as const, scale: true, axisLabel: { formatter: "${value}" } },
    series: drawn.map((g) => ({
      name: g.gpu, type: "line", showSymbol: false,
      data: g.points!.map(([ts, v]) => [ts * 1000, v]),
      lineStyle: { width: 1.5, color: gpuColor(g.gpu) }, itemStyle: { color: gpuColor(g.gpu) },
      emphasis: { focus: "series" },
    })),
  }), [drawn, themeVersion]);

  const settledText = (fw?.settled || [])
    .map((s) => `${s.month} 实际落在 ${s.lo != null && s.hi != null ? `$${s.lo}~${s.hi}` : s.lo != null ? `≥$${s.lo}` : `<$${s.hi}`} 档`)
    .join(" · ");

  // 预期曲线（term structure）：已结算月的实际落点 + 各在市结算月的隐含预期中位。
  // 两段都是 Ornn 指数「月均」口径——同一把尺子，连成一条时间线是合法的
  // （与 Vast 日中位历史曲线不同口径，所以这张图独立放在远期区、不与上方主图混）。
  const hasCurve = months.some((m) => m.implied_median?.bound === "exact");
  const curveOption = useMemo(() => {
    if (!hasCurve) return null;
    // 只画有完整区间的结算月：单边结果（全 yes / 全 no）只是「高于/低于某档」的
    // 开放区间，画成精确点就是把边界当实际值——那些月留在下方文字行里表述
    const actual = (fw?.settled || [])
      .filter((s) => s.lo != null && s.hi != null)
      .map((s) => ({ month: s.month, mid: (s.lo! + s.hi!) / 2 }));
    const expected = months
      .filter((m) => m.implied_median?.bound === "exact")
      .map((m) => ({ month: m.month, mid: m.implied_median!.value }));
    const cats = [...new Set([...actual.map((a) => a.month), ...expected.map((e) => e.month)])].sort();
    const lastActualIdx = actual.length ? cats.indexOf(actual[actual.length - 1]!.month) : -1;
    const actualData = cats.map((c) => actual.find((a) => a.month === c)?.mid ?? null);
    // 预期线从最后一个实际点起笔，视觉上连续
    const expectedData = cats.map((c, i) => {
      const e = expected.find((x) => x.month === c);
      if (e) return e.mid;
      return i === lastActualIdx ? actual[actual.length - 1]!.mid : null;
    });
    const tk = chartTokens();
    return {
      grid: { left: 8, right: 8, top: 12, bottom: 8, containLabel: true },
      tooltip: {
        trigger: "axis" as const,
        valueFormatter: (v: unknown) => (typeof v === "number" ? `$${v.toFixed(2)}` : "—"),
      },
      xAxis: { type: "category" as const, data: cats, axisLabel: { rotate: 28 } },
      yAxis: { type: "value" as const, scale: true, axisLabel: { formatter: "${value}" } },
      series: [
        {
          name: "已结算月实际（区间中点）", type: "line" as const, data: actualData,
          symbol: "circle", symbolSize: 5, showSymbol: true, lineStyle: { width: 1.5, color: tk.text2 },
          itemStyle: { color: tk.text2 }, connectNulls: false,
        },
        {
          name: "市场预期中位", type: "line" as const, data: expectedData,
          symbol: "circle", symbolSize: 4, showSymbol: true, lineStyle: { width: 1.5, type: "dashed" as const, color: tk.warn },
          itemStyle: { color: tk.warn }, connectNulls: false,
        },
      ],
    };
  }, [fw, months, hasCurve, themeVersion]);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-3">
          <span className="num">{hasData ? `更新于 ${data!.generated_at}` : "历史、现货、远期三组数，都来自零鉴权公开接口"}</span>
          {/* 先给存档、后台刷：用户必须看得出他现在看的是哪一份 */}
          {refreshing && hasData && (
            <span className="inline-flex items-center gap-1 rounded-xs bg-layer px-1.5 py-0.5 text-micro text-2">
              <Loader2 className="h-3 w-3 animate-spin" /> 刷新中，下面是上次的存档
            </span>
          )}
          {loading && <span role="status" className="text-micro">正在取数据…</span>}
          {staleNote && <span className="text-micro text-warn">{staleNote}</span>}
        </span>
        <Button size="sm" variant="secondary" onClick={refresh} disabled={refreshing}
          icon={refreshing ? <Loader2 className="animate-spin" /> : <RefreshCw strokeWidth={1.75} />}>
          {refreshing ? "抓取中，远期合约逐档拉取约 1 分钟" : "刷新"}
        </Button>
      </div>

      {err && (
        <div className="mb-3 flex items-center gap-2 text-body alert-error">
          <AlertCircle className="h-4 w-4 shrink-0" /> {err}
        </div>
      )}
      {data?.errors && data.errors.length > 0 && (
        <div className="mb-3 text-caption alert-warn">
          <p className="mb-1 font-medium">本轮有数据源没取到，对应区块显示上一次的数据：</p>
          {data.errors.map((e, i) => <p key={i}>· {e}</p>)}
        </div>
      )}

      {!hasData && !err && !loading && !refreshing ? (
        <p className="py-8 text-center text-body text-3">
          还没有抓取数据。点右上角「刷新」拉取，约 30 秒。
        </p>
      ) : hasData && (
        <div className="space-y-6">
          {/* ① 近一年走势 */}
          <section>
            <SectionHead title="近一年租金走势 · 每日中位价" meta={data!.history_source}>
              {drawn.length > 0 && <InlineLegend items={drawn.map((g) => ({ name: g.gpu, color: gpuColor(g.gpu) }))} />}
              {histStale.length > 0 && <StaleBadge observedAt={histStale[0]!.observed_at} fetchError={histStale[0]!.fetch_error} />}
            </SectionHead>
            {drawn.length ? (
              <EChart option={trendOption} height={300} />
            ) : (
              <p className="py-6 text-center text-body text-3">
                历史序列暂不可用{histGpus.find((g) => g.err) ? `：${histGpus.find((g) => g.err)!.err}` : ""}
              </p>
            )}
          </section>

          {/* ② 现货 */}
          <section>
            <SectionHead title="现货租金 · 最新观测值" meta={data!.spot_source} />
            <dl className="metric-strip rounded-lg bg-layer/40" aria-label="现货租金">
              {data!.spot.gpus.map((g) => <SpotCell key={g.gpu} g={g} />)}
            </dl>
            <p className="mt-1 text-caption text-3">中位价 = 上方曲线的最新点。</p>
          </section>

          {/* ③ 远期 */}
          <section>
            <SectionHead title="远期 · 全球资金的预期概率（仅 B200）"
              meta={<>{data!.forward_source}
                {fw?.n_contracts != null && ` · 在市合约 ${fw.n_contracts} 张 · 有报价结算月 ${months.length} 个${
                  fw.n_months != null && fw.n_months > months.length ? `（另 ${fw.n_months - months.length} 个月暂无报价）` : ""}`}</>}>
              {fw?.stale && <StaleBadge observedAt={fw.observed_at} fetchError={fw.fetch_error} />}
            </SectionHead>
            {fw?.err ? (
              <p className="flex items-start gap-1.5 text-caption text-2">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-error" strokeWidth={1.75} /> 没取到：{fw.err}
              </p>
            ) : fw?.unavailable ? (
              <p className="text-body text-2">{fw.note}（市场状态，不是故障）</p>
            ) : months.length > 0 ? (
              <>
                {/* 预期曲线：实线 = 已结算实际，虚线 = 各月预期中位，同为月均口径 */}
                {curveOption && (
                  <div className="mb-4">
                    <div className="mb-1 flex items-center gap-2">
                      <InlineLegend items={[
                        { name: "已结算月实际（区间中点）", color: chartTokens().text2 },
                        { name: "市场预期中位", color: chartTokens().warn, dashed: true },
                      ]} />
                      <InfoTip label="预期曲线口径">同一把尺子（Ornn 指数月均）：实线是已结算月的实际落点（取区间中点），虚线是各结算月的市场预期中位。</InfoTip>
                    </div>
                    <EChart option={curveOption} height={220} />
                  </div>
                )}
                <Tabs variant="chip" size="sm" label="远期结算月" className="mb-3"
                  value={month?.month ?? ""}
                  options={months.map((m) => ({ key: m.month, label: <span className="num">{m.month}</span> }))}
                  onChange={(key) => setActiveMonth(Math.max(0, months.findIndex((m) => m.month === key)))} />
                {month && <ForwardMonthPanel m={month} />}
                {settledText && (
                  <p className="mt-3 text-caption text-3">
                    已结算月份（月均实际落点，可与上方历史曲线互证）：<span className="num">{settledText}</span>
                  </p>
                )}
              </>
            ) : fw?.lowest ? (
              <p className="text-body leading-6 text-2">
                <span className="num text-1">{fw.lowest.month}</span> 合约月：公开预期市场给出的「月均租价低于最低档{" "}
                <span className="num text-1">${fw.lowest.strike_usd}</span>/卡时」的概率约{" "}
                <span className="num text-1">{(fw.lowest.p_below * 100).toFixed(1)}%</span>。
                <span className="block text-caption text-3">只有这一个读数：这次没取到逐档阶梯，不画分布、不算中位数。</span>
              </p>
            ) : (
              <p className="text-body text-2">这次的取数结果里没有远期这一项。</p>
            )}
          </section>

          {/* ④ 怎么读 */}
          <section className="border-t border-line pt-4">
            <SectionHead title="怎么读这组数（三条口径边界）" />
            <ol className="list-decimal space-y-1 pl-5 text-caption leading-relaxed text-2">
              {data!.how_to_read.map((h, i) => <li key={i}>{h}</li>)}
            </ol>
          </section>
        </div>
      )}
    </div>
  );
}

export function Signals() {
  // 当前小栏目由路由驱动（/signals/:tab），可以直接收藏、分享；侧栏只到产业信号这一级。不认识的参数回落到第一个
  const { tab: tabParam } = useParams();
  const navigate = useNavigate();
  const tab = TABS.some((t) => t.key === tabParam) ? tabParam! : TABS[0]!.key;
  const cur = TABS.find((t) => t.key === tab)!;

  useAiPage({
    key: `signals:${tab}`,
    title: `产业信号 · ${cur.label}`,
    context: `产业信号 · 当前小栏目「${cur.label}」：${cur.desc}。可选小栏目：${TABS.map((t) => t.label).join("、")}。`,
    suggestions: ["这个信号怎么读", "它领先还是滞后", "什么情况下算转向"],
  });

  return (
    <div>
      <PageHeader title="产业信号" description="零鉴权公开数据直连，每期加一个小栏目。" />

      {TABS.length > 1 && (
        <Tabs variant="nav" label="产业信号小栏目" className="mb-4" value={tab}
          options={TABS.map(({ key, label }) => ({ key, label }))}
          onChange={(key) => navigate(`/signals/${key}`)} />
      )}

      <Panel title={cur.label} meta={cur.desc}>
        {cur.key === "gpu-rent" && <GpuRentPanel />}
      </Panel>

      <p className="mt-3 text-caption text-3">
        只呈现公开接口的价格事实与合约报价，不产出「过剩 / 短缺」的判断，不构成任何建议；怎么解读交给你自己接入的 AI（工具名 query_gpu_rent）。
      </p>
      <Disclaimer />
    </div>
  );
}

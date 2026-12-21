/**
 * 乌江望月 · 盘中版并进模式页的同一骨架：
 * - 今天：盘中选股（按已完成的分钟选股并模拟持仓，交易时段可每分钟刷新；页面在前台才刷新）；
 * - 战绩：组合回测（按历史分钟线重放）；
 * - 规矩：四组打法各一句白话，下面是每组开关、仓位倍率、账户参数和「单看这一组」。
 * 全部是程序按规矩重放的虚拟账户，不经过 AI，不进页面上下文。
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { usePrivacyMode } from "@/hooks/usePrivacyMode";
import { tacticsViewQuery } from "@/lib/query/shared";
import { tacticsApi } from "@/lib/tactics";
import { IntradayMode, useIntradayState } from "@/tactics/IntradayMode";
import { sourceLine } from "./model";
import { FourRules } from "./FourRules";
import type { RulesView } from "./types";

const NAME = "乌江望月 · 盘中版";
type Page = "run" | "live" | "solo";

/** 三个页签共用：模拟账户状态、行情面板（看可用交易日）、补齐历史行情 */
function IntradayPane({ page }: { page: Page }) {
  const state = useIntradayState(true);
  const view = useQuery(tacticsViewQuery());
  const client = useQueryClient();
  const hide = usePrivacyMode().on;
  const [preparing, setPreparing] = useState(false);
  const panel = view.data?.panel ?? null;
  const prepareHistory = () => {
    setPreparing(true);
    void tacticsApi.prepareExamples()
      .then(() => client.invalidateQueries({ queryKey: tacticsViewQuery().queryKey }))
      .catch(() => undefined)
      .finally(() => setPreparing(false));
  };
  return <IntradayMode state={state} panel={panel} active hide={hide} coverage={null}
    page={page} select={() => undefined} embedded prepareHistory={prepareHistory}
    preparing={preparing || !!panel?.updating || !!view.data?.side?.running} />;
}

export function IntradayToday() {
  return <div className="modes-today">
    <p className="modes-sub">盘中版在交易时段按分钟出手。这里按已经走完的分钟选股并模拟持仓，打开「交易时段每分钟刷新」后，页面在前台时每分钟更新一次。</p>
    <IntradayPane page="live" />
    <p className="modes-source">{sourceLine(NAME, 1)}</p>
  </div>;
}

export function IntradayRecord() {
  return <div className="modes-record">
    <IntradayPane page="run" />
    <p className="modes-source">{sourceLine(NAME, 1)}</p>
  </div>;
}

export function IntradayRules({ rules }: { rules: RulesView | null }) {
  return <div className="modes-rules">
    {rules && <FourRules rules={rules.rules} />}
    {rules && rules.groups.length > 0 && <section className="modes-section" aria-label="四组打法">
      <h3 className="modes-h3">四组打法</h3>
      <ul className="modes-groups">{rules.groups.map((g) => <li key={g.key}>
        <b>{g.name}</b><span>{g.text}</span><span className="num text-3">{g.enabled ? `仓位 ${Math.round(g.scale * 100)}%` : "关"}</span>
      </li>)}</ul>
    </section>}
    <IntradayPane page="solo" />
    <p className="modes-source">{sourceLine(NAME, rules?.provenance.version ?? 1)}</p>
  </div>;
}

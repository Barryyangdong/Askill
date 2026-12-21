import type {
  PersonalWatchDay, PersonalWatchPlan, PersonalWatchSnapshot, PersonalWatchView,
} from "../../../../../../orchestrator/src/finance/contract/personal_watch.ts";
export type {
  PersonalWatchDay as Day, PersonalWatchPlan as Plan, PersonalWatchSnapshot as Snapshot,
  PersonalWatchAction as Action, PersonalWatchView as View, PersonalWatchMembers as Members,
} from "../../../../../../orchestrator/src/finance/contract/personal_watch.ts";

export interface PickedStock { code: string; name: string }
export interface Draft { from?: PersonalWatchPlan; replace?: boolean; stocks: PickedStock[]; name?: string; origin?: string }
export const statusText = (s: PersonalWatchSnapshot | undefined) =>
  !s ? "等待采集" : s.met === null ? "数据待核" : s.met ? "同时满足" : "未同时满足";

export function observedPlans(view: PersonalWatchView) {
  const rows: {plan: PersonalWatchPlan; record?: PersonalWatchDay}[] = [...view.records].map(record => ({plan:record.plan,record}));
  if (view.date !== view.today) return rows;
  const current = view.plans.map(plan => ({plan, record:view.records.find(r => r.plan.id === plan.id)}));
  return [...current, ...rows.filter(r => !view.plans.some(p => p.id === r.plan.id))];
}

export function checkpoints(day: PersonalWatchDay) {
  const points = new Map<string, {label: string; data: PersonalWatchSnapshot}>();
  const add = (label:string, data?: PersonalWatchSnapshot | null) => {
    if (data) points.set(data.at, {label,data});
  };
  add("最近采集",day.latest);
  for (const point of day.transitions ?? []) add(point.met ? "再次满足" : "不再满足",point);
  add("首次满足",day.first);
  add("首次失效",day.lost);
  if (day.close) {
    const label = points.get(day.close.at)?.label;
    add(label && label !== "最近采集" ? label + " · 收盘" : "收盘复核",day.close);
  }
  return [...points.values()].sort((a,b)=>Date.parse(a.data.at)-Date.parse(b.data.at));
}

export const personalPath = "/watch/personal";
export const endpoint = "/view/personal_watch";

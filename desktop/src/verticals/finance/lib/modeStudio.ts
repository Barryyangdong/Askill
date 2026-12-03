export interface ModeRule {id:string;version:number;name:string;query:Record<string,string>;created_at:string}
export interface ModeCombination {id:string;version:number;name:string;rules:{id:string;version:number}[];limit:number;created_at:string}
export interface ModeRun {id:string;created_at:string;combination:ModeCombination;rules:ModeRule[];results:{gaps:string[];universe:{label:string;as_of:string|null};quotes:{source:string;fetched_at:string|null;cached:boolean}}[];samples:{symbol:string;name:string;rule:string;status:string;checks:{id:string;state:string;shown:string}[]}[];added:string[];removed:string[];uncertain?:string[];previous_id:string|null}
export interface ModeStore {rules:ModeRule[];combinations:ModeCombination[];runs:ModeRun[];tracking?:Record<string,{enabled:boolean;enabled_at:string;last_attempt:string|null;error:string|null}>}
export const MODE_METRICS=[['change_pct','涨跌幅（%）'],['volume_ratio','量比'],['turnover','换手率（%）'],['amount','成交额（亿元）'],['market_cap','总市值（亿元）'],['pe_ttm','市盈率 TTM'],['pb','市净率']] as const;
export const SAMPLE_LABELS:Record<string,string>={included:'纳入观察',unmet:'条件不符',missing:'缺少数据',duplicate:'重复样本',capacity:'名额已满'};
const UNIVERSE_LABELS:Record<string,string>={watch:'自选',hs300:'沪深300',a500:'中证A500',zz500:'中证500',zz1000:'中证1000',zz2000:'中证2000',sz50:'上证50',kc50:'科创50',cyb:'创业板指'};
/** 规则条件写成一行人话：自选 · 非 ST · 成交额（亿元） ≥ 1 · 量比 ≥ 1.5 */
export function describeModeQuery(query:Record<string,string>):string{
 const parts=[UNIVERSE_LABELS[query.universe??'']??query.universe??'范围未知'];
 if(query.exclude_st==='1')parts.push('非 ST');
 if(query.exclude_halted==='1')parts.push('非停牌');
 for(const [id,label] of MODE_METRICS){
  const min=query[`${id}_min`],max=query[`${id}_max`];
  if(min&&max)parts.push(`${label} ${min}～${max}`);else if(min)parts.push(`${label} ≥ ${min}`);else if(max)parts.push(`${label} ≤ ${max}`);
 }
 return parts.join(' · ');
}
/** 每个规则 id 只留最新版本（修订会追加新版本，旧版本留在组合和快照里） */
export const latestRules=(rules:ModeRule[])=>rules.filter(r=>!rules.some(x=>x.id===r.id&&x.version>r.version));

import { fetchEndpoint, ledgerList, ledgerReplace, ledgerUpsert, ServiceError, type ServiceContext } from "../service.ts";
import { alertNotices, localClock } from "../notify.ts";
import { wquotesOf, type WQuote } from "./shortline/watch.ts";
import { registerView } from "../views.ts";
import { coordination } from "../coordination.ts";
import { dateFormat } from "../intl_cache.ts";
import { cnQuoteCode } from "./market_symbol.ts";
import { readingText, ruleText } from "./observation_text.ts";
import { declareDocKind, declareStreamKind, userStore } from "../user_store.ts";

// 都在数据目录本身:observation-checks.json、observation-notices.json、observation-events.jsonl
declareDocKind("observation-checks", { dir: "." });
declareDocKind("observation-notices", { dir: "." });
declareStreamKind("observation-events", { dir: "." });
const CHECKS = "observation-checks", NOTICES = "observation-notices", EVENTS = "observation-events";

/**
 * metric:price 现价 / pct 涨跌幅 / amount_yuan 成交额(元);
 * limit_up / limit_down 触及涨停价 / 跌停价:operator、value 照 schema 要填(页面填 gte / lte 和 0),判定时不看 value,
 * 现价 ≥ 涨停价 − 0.005 / 现价 ≤ 跌停价 + 0.005 算触及(价格按分报,差半分以内就是同一价位)。
 */
export interface ObservationRule {mode?:"once"|"close"|"manual";metric:"price"|"pct"|"amount_yuan"|"limit_up"|"limit_down";operator:"gte"|"lte";value:number}
export const RULE_METRICS=["price","pct","amount_yuan","limit_up","limit_down"] as const;
/** 涨跌停价按分报,和现价差在半分以内算同一价位 */
const LIMIT_EPS=0.005;
export function evaluateRule(rule:ObservationRule,quote:WQuote|undefined,now:Date,createdAt:string) {
  if(!(RULE_METRICS as readonly string[]).includes(rule.metric)||!["gte","lte"].includes(rule.operator)||!Number.isFinite(rule.value)||!Number.isFinite(Date.parse(createdAt)))return {status:"unknown",reason:"条件定义或建立时间无效"};
  if(!quote||!/^\d{14}$/.test(quote.quote_time))return {status:"unknown",reason:"行情时间缺失"};
  const t=quote.quote_time;
  const at=Date.parse(`${t.slice(0,4)}-${t.slice(4,6)}-${t.slice(6,8)}T${t.slice(8,10)}:${t.slice(10,12)}:${t.slice(12,14)}+08:00`);
  if(!Number.isFinite(at)||now.getTime()-at>90000||at>now.getTime()+5000||at<Date.parse(createdAt))return {status:"unknown",reason:"行情过期或早于条件建立时间"};
  if(rule.metric==="limit_up"||rule.metric==="limit_down"){
    const price=quote.price,limit=quote[rule.metric];
    if(price===null||!Number.isFinite(price))return {status:"unknown",reason:"现价缺失"};
    if(limit===null||!Number.isFinite(limit)||limit<=0)return {status:"unknown",reason:rule.metric==="limit_up"?"涨停价缺失":"跌停价缺失"};
    const hit=rule.metric==="limit_up"?price>=limit-LIMIT_EPS:price<=limit+LIMIT_EPS;
    return {status:hit?"triggered":"waiting",reason:"",value:price,limit,quote_time:t};
  }
  const value=quote[rule.metric];
  if(value===null||!Number.isFinite(value))return {status:"unknown",reason:"指标缺失"};
  return {status:(rule.operator==="gte"?value>=rule.value:value<=rule.value)?"triggered":"waiting",reason:"",value,quote_time:t};
}
const hms=(t:string)=>`${t.slice(8,10)}:${t.slice(10,12)}:${t.slice(12,14)}`;
/** 命中后写进 verdict_note 的话,提醒里也是这一句 */
export function hitNote(rule:ObservationRule,result:ReturnType<typeof evaluateRule>):string {
  const r=result as {value:number;limit?:number;quote_time:string};
  return `条件命中：${ruleText(rule)}${r.limit===undefined?"":` ${r.limit} 元`}（${readingText(rule.metric,r.value)}，行情时间 ${hms(r.quote_time)}）；来源：腾讯行情快照。只确认该读数，不判断投资观点成立。`;
}
interface PendingNotice {id:string;symbol:string;/** 命中那一刻报价里的股票名;没给就只写代码 */name?:string;statement:string;reason:string;touch?:string;close?:boolean}
type FirstHit={quote_time:string;value:number;limit?:number;original_due?:string};

/** 仅接受当日收盘窗口的行情，过期行情、错过收盘均交由人工。 */
export function observationStep(rule:ObservationRule,first:Pick<FirstHit,"quote_time">|undefined,result:ReturnType<typeof evaluateRule>,date:string) {
  if (!result.quote_time || result.value == null) return;
  const time = result.quote_time;
  const hit = result.status === "triggered";
  if (time.slice(0,8)!==date.replaceAll("-","")) return;
  if (rule.mode==="close" && time.slice(8)>="150000" && time.slice(8)<"150500") {
    if (first ? first.quote_time.slice(0,8)!==time.slice(0,8) || first.quote_time>time : !hit) return;
    return {stage:"close" as const, hit};
  }
  if (!hit || first || time.slice(8)>="150000" && rule.mode==="close") return;
  return {stage:rule.mode==="close"||rule.mode==="manual"?"touch" as const:"once" as const, hit};
}
/**
 * 设成「收盘核验」、今天盘中触达了的：15:05 以前由上面那一步拿收盘价自动判，这会儿还轮不到用户。
 * 过了点还没判成（程序没开着、没取到收盘价）的照常算到期，请用户自己判。
 */
export function awaitingClose(record:Record<string,unknown>,now=new Date()):boolean {
  const {day,hm}=localClock(now,"Asia/Shanghai");
  const touched=String((record.first_hit as Partial<FirstHit>|undefined)?.quote_time??"").slice(0,8);
  return (record.rule as Partial<ObservationRule>|undefined)?.mode==="close"&&record.due===day&&touched===day.replaceAll("-","")&&hm<"15:05";
}
async function readDoc<T>(dataRoot:string,kind:string,fallback:T):Promise<T> {
  const doc=await userStore(dataRoot).docs.get(kind,kind);
  return doc?JSON.parse(doc.body) as T:fallback;
}
const writeDoc=async(dataRoot:string,kind:string,value:unknown)=>{await userStore(dataRoot).docs.put(kind,kind,JSON.stringify(value));};
async function deliverPending(ctx:ServiceContext,pending:PendingNotice[]) {
  const records=(await ledgerList(ctx,"criterion")).criterion??[];
  for(const item of [...pending]) {
    const record=records.find(r=>r.id===item.id);
    if(record && (item.touch ? record.status==="pending" && record.statement===item.statement && (record.first_hit as FirstHit|undefined)?.quote_time===item.touch :
        record.verdict_note===item.reason&&["met","broken"].includes(String(record.status)))) {
      // 进收件箱,并发到自己接上的去处(微信、群机器人、系统通知);同一个编号只发一次
      await alertNotices(ctx,[{id:`criterion-${item.id}${item.touch?`-${item.touch}`:item.close?"-close":""}`,job:"observation",job_label:"观察条件",title:`${item.name?`${item.name} ${item.symbol}`:item.symbol} · ${item.touch?"首次触达":item.close?"收盘核验":"条件命中"}`,lines:[item.statement,item.reason],link:`/observations?id=${encodeURIComponent(item.id)}`}]);
    }
    // An unapplied or edited verdict must not produce a stale notification.
    pending.splice(pending.indexOf(item),1);await writeDoc(ctx.dataRoot,NOTICES,pending);
  }
}
async function fetchQuotes(ctx:ServiceContext,codes:string[],signal:AbortSignal):Promise<Map<string,WQuote>> {
  const envs:unknown[]=[];
  for(let i=0;i<codes.length;i+=50){const r=await fetchEndpoint(ctx,{endpoint:"tx_quotes_batch",args:{codes:codes.slice(i,i+50).map(cnQuoteCode)},consistency:{mode:"fresh"},signal});envs.push(r.envelope);}
  return wquotesOf(envs);
}
/**
 * 同一数据目录同时只评估一轮:待投递提醒(observation-notices)和核验结果(observation-checks)在整轮(跨多次取数 await)
 * 里按内存副本读改写,两个进程(或同进程两次调用)交错就会互相覆盖。用占位 observation-eval(范围是这个数据目录)标记谁在跑,
 * 拿不到 = 别处正在评估,这一轮跳过。这两份只有评估这一处写,所以占着时整份写回。
 */
export async function evaluateObservations(ctx:ServiceContext,signal:AbortSignal,fetch:typeof fetchQuotes=fetchQuotes) {
  const release=await coordination(ctx.dataRoot).tryHold("observation-eval");
  if(!release)return;
  try {
    const pending=await readDoc<PendingNotice[]>(ctx.dataRoot,NOTICES,[]);
    await deliverPending(ctx,pending);
    const records=((await ledgerList(ctx,"criterion")).criterion??[]).filter(r=>r.status==="pending"&&r.rule&&/^\d{6}$/.test(String(r.symbol??"")));
    if(!records.length)return;
    const quotes=await fetch(ctx,[...new Set(records.map(r=>String(r.symbol)))],signal);const now=new Date();const date=dateFormat("en-CA",{timeZone:"Asia/Shanghai",year:"numeric",month:"2-digit",day:"2-digit"}).format(now);
    const checks=await readDoc<Record<string,unknown>>(ctx.dataRoot,CHECKS,{});
    for(const record of records){
      const result:ReturnType<typeof evaluateRule>=record.due&&String(record.due)<date?{status:"expired",reason:"观察期已结束，请复核"}:evaluateRule(record.rule as ObservationRule,quotes.get(String(record.symbol)),now,record.created_at);
      checks[record.id]={...result,checked_at:now.toISOString()};
      const rule=record.rule as ObservationRule;
      const first=record.first_hit as FirstHit|undefined;
      const step=observationStep(rule,first,result,date);
      if(!step)continue;
      // Re-read before writing so a user pause/edit cannot be overwritten by an in-flight fetch.
      const current=((await ledgerList(ctx,"criterion")).criterion??[]).find(r=>r.id===record.id);
      if(!current||current.updated_at!==record.updated_at||current.status!=="pending")continue;
      const touch=step.stage==="touch", close=step.stage==="close";
      const reason=touch?`首次触达 · ${hms(result.quote_time!)} · ${readingText(rule.metric,result.value!)}，${rule.mode==="close"?"待收盘核验":"待人工复核"}。来源：腾讯行情快照。`
        :close?`收盘${step.hit?"仍满足":"未满足"} · ${hms(result.quote_time!)} · ${readingText(rule.metric,result.value!)}。来源：腾讯行情快照。`:hitNote(rule,result);
      const first_hit=first??{quote_time:result.quote_time!,value:result.value!,...(result.limit!=null?{limit:result.limit}:{}),original_due:String(record.due??"")};
      // Persist delivery intent and evidence before changing the criterion. A restart can
      // retry the local notification only when the exact verdict actually committed.
      const name=quotes.get(String(record.symbol))?.name.trim();
      pending.push({id:record.id,symbol:String(record.symbol),...(name?{name}:{}),statement:String(record.statement),reason,...(touch?{touch:first_hit.quote_time}:{}),close});
      await writeDoc(ctx.dataRoot,NOTICES,pending);
      await userStore(ctx.dataRoot).streams.append(EVENTS,EVENTS,[JSON.stringify({at:now.toISOString(),criterion:record,result,phase:"observed"})]);
      try {
        await ledgerUpsert(ctx,{kind:"criterion",record:{...record,first_hit,
          ...(touch?{due:date}:{status:(record.type==="falsifier")===step.hit?"broken":"met",judged_at:date,verdict_note:reason})}});
      } catch (e) {
        if (!(e instanceof ServiceError && e.code === "version_conflict")) throw e;
        delete checks[record.id];
      }
      await deliverPending(ctx,pending);
    }
    await writeDoc(ctx.dataRoot,CHECKS,checks);
  } finally {await release().catch(()=>{/* 占位到期自己会放 */});}
}
registerView({
  id: "observation_checks", label: "条件核验",
  run: async ctx => readDoc(ctx.dataRoot, CHECKS, {}),
  act: async (ctx, { action, id }) => {
    if (action !== "stop" || typeof id !== "string" || !id) throw new ServiceError("bad_request", "请选择要停止的记录");
    const [record] = await ledgerReplace(ctx, {
      kind: "criterion", match: r => r.id === id,
      records: ([current]) => {
        if (!current) throw new ServiceError("not_found", "原计划已删除");
        if (current.status === "dropped") return [current];
        if ((current.status ?? "pending") !== "pending") throw new ServiceError("version_conflict", "计划已判定，请刷新查看最新状态");
        return [{ ...current, status: "dropped" }];
      },
    });
    return record;
  },
});

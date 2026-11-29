import type { MentorPlaybook, PlaybookRule } from "./mentor_playbook.ts";
import type { ViewFact } from "./mentor_view_frames.ts";

export type ReadoutLevel="tested"|"candidate"|"contested"|"secondary"|"none";
type Group=NonNullable<ViewFact["group"]>;
export interface MarketReadout {
  level:ReadoutLevel; headline:string; summary:string; notice:string; ruleId?:string; factIds:string[];
}
const defaultGroups:Record<PlaybookRule["purpose"],Group[]>={
  theme:["themes","leaders","emotion"],risk:["emotion","breadth","leaders"],
  plan:["intraday","leaders","emotion"],behavior:["emotion","intraday","breadth"],
};
const priority:Record<Group,string[]>={
  index:["day-index"],breadth:["day-breadth-counts","day-breadth-distribution"],
  emotion:["money_effect_median_ret","intraday-feedback","day-emotion","day-facts","broken_rate","cohort"],
  themes:["day-theme-structure"],leaders:["day-ladder","intraday-leaders","day-structure","day-turnover"],flows:["day-board-flow","day-dragon-net","day-margin","day-volume"],
  intraday:["day-path","day-index-intraday"],events:["day-session-events","day-abnormal"],
};
export function factGroup(f:ViewFact):Group|undefined {
  if (f.group) return f.group;
  if (f.id.startsWith("theme-")) return f.id.endsWith("-sample")?"leaders":"themes";
  if (/同组|题材|板块/.test(f.label)) return "themes";
  if (/样本反馈|炸板|昨日涨停|市场涨停/.test(f.label)) return "emotion";
  return undefined;
}
export function methodLevel(r:PlaybookRule):Exclude<ReadoutLevel,"none"> {
  return r.reading?.basis==="secondary"?"secondary":r.status;
}
export function dimensionsFor(r:PlaybookRule):Group[] {
  return r.reading?.dimensions ?? defaultGroups[r.purpose];
}
const standing={tested:4,candidate:3,contested:2,secondary:1};
export function orderedReadings(book:MentorPlaybook,facts:ViewFact[]) {
  const available=new Set(facts.map(factGroup));
  const count=(r:PlaybookRule)=>dimensionsFor(r).filter(g=>available.has(g)).length;
  return book.rules.filter(r=>count(r)>0).sort((a,b)=>
    standing[methodLevel(b)]-standing[methodLevel(a)] ||
    Number(available.has(dimensionsFor(b)[0]))-Number(available.has(dimensionsFor(a)[0])) ||
    count(b)-count(a));
}
// Data fields are chosen by the question in the distilled rule, not by looking up quotations.
const metrics:[Group,RegExp,string[]][]=[
  ["emotion",/炸板|封板失败|封不住|能留下多少|反复开板|封板质量/,["broken_rate","broken-rate","day-broken-pool"]],
  ["emotion",/接三板|更高的板|逐级/,["day-emotion","intraday-tiers"]],
  ["emotion",/亏钱效应|补跌|昨天追强|溢价|昨天封住/,["money_effect_median_ret","intraday-feedback","day-facts"]],
  ["index",/成交|容量|量能|放量|缩量/,["day-index","day-volume"]],
  ["leaders",/二板|晋级|梯队|换手后/,["day-ladder","intraday-tiers"]],
  ["leaders",/仍领涨|抢先|早盘冲在前|板块地位|原先的强股|核心股和板块/,["day-leader-path","intraday-leaders"]],
  ["leaders",/首板/,["day-firstboard"]],
  ["leaders",/容量|趋势股/,["day-turnover"]],
  ["leaders",/领涨|龙头|前排|强股|核心股|回封/,["day-structure","intraday-leaders"]],
  ["flows",/龙虎榜|席位|收盘榜单/,["day-dragon-net"]],
  ["flows",/成交|放量|缩量|量能|多路资金/,["day-board-flow"]],
  ["events",/监控|公告|预警/,["day-abnormal"]],
  ["events",/回封|反包|首封|事件|消息/,["day-session-events"]],
  ["intraday",/指数.{0,3}回落|指数冲关|指数冲高|阴线|长上影/,["day-index-intraday"]],
];
const keyOf=(f:ViewFact)=>f.id.split("/").at(-1)!.replace(/^day-/,"");
const find=(facts:ViewFact[],id:string)=>facts.find(f=>keyOf(f)===id.replace(/^day-/,""));
function pickFact(group:Group,facts:ViewFact[],question:string) {
  const entries=facts.filter(f=>factGroup(f)===group);
  const matching=metrics.filter(([g,pattern])=>g===group && pattern.test(question)).flatMap(([, ,ids])=>ids);
  for (const id of [...matching,...priority[group]]) {
    const exact=find(entries,id);
    if (exact) return exact;
  }
  return entries[0];
}
const stop=(s:string)=>s.replace(/[；;。\s]+$/,"")+"。";
export function presentMarketFact(f:ViewFact,question:string):{sentence:string;signal?:string;sign?:number} {
  const clauses=f.text.trim().split(/[；;。]/).filter(Boolean);
  const group=factGroup(f);
  const key=keyOf(f);
  if (group==="breadth") {
    const counts=/上涨\s*(\d+)\s*家[，,、 ]+下跌\s*(\d+)\s*家/.exec(f.text);
    if (counts) return {sign:Math.sign(+counts[1]-+counts[2]),signal:+counts[1]>+counts[2]?"上涨家数占多":+counts[1]<+counts[2]?"下跌家数占多":"涨跌家数相当",
      sentence:"全市场上涨 "+counts[1]+" 家，下跌 "+counts[2]+" 家。"};
  }
  if (key==="money_effect_median_ret" || key==="feedback" || key==="intraday-feedback") {
    const m=/中位数\s*([+-]?[\d.]+)%/.exec(f.text);
    if (m) return {sign:Math.sign(Number(m[1])),signal:Number(m[1])>0?"昨日涨停组还有溢价":Number(m[1])<0?"昨日涨停组承压":"昨日涨停组涨幅中位数持平",
      sentence:"昨天涨停的股票，今天涨幅中位数是 "+m[1]+"%。"};
  }
  if (key==="theme-structure") {
    const s=clauses[0];
    if (s) {
      const first=/^(.+?) 涨停 (\d+) 只.*?首板 (\d+)只.*?昨天涨停的 (\d+) 只，今天 (\d+) 只继续涨停/.exec(s);
      if (first) {
        if(/接力|延续|续板|持续性/.test(question)) return {signal:Number(first[4])>0 && Number(first[5])===0?first[1]+"以首板扩散，昨日组未续板":undefined,
          sentence:first[1]+"涨停 "+first[2]+" 只，其中 "+first[3]+" 只是首板。昨天涨停的 "+first[4]+" 只，今天续板 "+first[5]+" 只。"};
        return {sentence:"按涨停原因归组，"+first[1]+"有 "+first[2]+" 只涨停股。"};
      }
      return {sentence:stop(s.replace(/，状态 [^，]+/,""))};
    }
  }
  if (key==="index" && /成交|量能|容量|放量|缩量/.test(question)) {
    const amount=clauses.find(c=>c.includes("沪深成交额")), average=clauses.find(c=>c.includes("20 日均量"));
    const actual=amount?.match(/([\d,.]+)\s*亿元/),mean=average?.match(/([\d,.]+)\s*亿元/);
    if(actual && mean) {
      const a=Number(actual[1].replaceAll(",","")),m=Number(mean[1].replaceAll(",",""));
      const relation=a>m?"高于":a<m?"低于":"等于";
      return {sentence:"沪深成交 "+actual[1]+" 亿元，"+relation+"近 20 个交易日均额 "+mean[1]+" 亿元。",signal:"沪深成交额"+relation+"近 20 日均额"};
    }
    if(actual) return {sentence:"沪深成交 "+actual[1]+" 亿元。"};
  }
  if (key==="index" && clauses.length) return {sentence:stop(clauses.filter(c=>c.includes("当日涨跌")).slice(0,2).join("，") || clauses[0])};
  if (key==="facts" && /亏钱|领跌|补跌|昨天追强/.test(question)) {
    const loss=/昨日涨停股有反馈 (\d+)只；昨日涨停股跌幅至少 5% (\d+)只/.exec(f.text);
    if(loss) return {sentence:"有反馈的 "+loss[1]+" 只昨日涨停股里，仍有 "+loss[2]+" 只跌幅至少 5%。"};
  }
  if(key==="emotion" && /三板|更高的板|晋级/.test(question)) {
    const levels=clauses.filter(c=>/^晋级率 (1进2|2进3|3板以上晋级)/.test(c)).map(c=>c.replace("晋级率 ","").replace("3板以上晋级","3 板以上"));
    if(levels.length) return {sentence:"分梯队看晋级率，"+stop(levels.join("，"))};
  }
  if (key==="structure") {
    const leader=clauses.find(c=>c.includes("连板股")),height=clauses.find(c=>c.includes("连板高度"));
    const stock=leader && /连板股 (\d{6}) (\S+)/.exec(leader),boards=height && /连板高度 (\d{6}) (\d+)板/.exec(height);
    if (stock && boards && stock[1]===boards[1]) return {sentence:stock[2]+"收在 "+boards[2]+" 连板。",signal:stock[2]+"收在 "+boards[2]+" 连板"};
    if (leader && height) return {sentence:stop(leader+"，"+height)};
  }
  if (key==="board-flow" && clauses[0]) return {sentence:"行业大单净额居前的有"+clauses.slice(0,2).join("、").replaceAll(/（\d+）/g,"")+"。"};
  if (key==="turnover" && clauses[0]) return {sentence:"成交额靠前的有"+clauses.slice(0,2).join("、")+"。"};
  if (key==="dragon-net" && clauses[0]) return {sentence:"龙虎榜净额居前的有"+clauses.slice(0,2).join("、")+"。"};
  if (key==="abnormal") return {sentence:"异动监控记录显示，"+stop(clauses.slice(0,3).join("，"))};
  if (key==="session-events") {
    const relevant=/再封|开板|回封/.test(question)?clauses.find(c=>c.includes("反复开板")):undefined;
    const parts=(relevant || clauses[0] || f.label).split("｜");
    return {sentence:parts.length===3?stop(parts[1]+parts[2]):"涨停池记录了"+stop(parts.join(" "))};
  }
  if (key==="firstboard") return {sentence:stop(clauses.slice(0,2).join("，")),signal:clauses[0]};
  if (key==="volume") return {sentence:stop(clauses[0]),signal:clauses[0]};
  if ((key==="broken_rate" || key==="broken-rate") && clauses[0]) return {sentence:stop(clauses[0]),signal:clauses[0]};
  if (key==="path" && clauses.length>1) {
    const points=clauses.flatMap(c=>{const m=/^(\d{2}:\d{2}).*?炸板率 ([\d.]+%)/.exec(c);return m?[m[1]+" 为 "+m[2]]:[];});
    if(points.length) return {sentence:"盘中炸板率，"+points.join("，")+"。"};
  }
  if (key==="leader-path" && clauses.length>1) {
    const first=clauses[0].match(/^(\d{2}:\d{2}).*?昨日最高板抽样 (.+)/),last=clauses.at(-1)!.match(/^(\d{2}:\d{2}).*?昨日最高板抽样 (.+)/);
    if(first && last) return {sentence:"昨天的最高板，"+first[1]+" 时"+first[2]+"，"+last[1]+" 时"+last[2]+"。"};
  }
  if (key==="index-intraday") return {sentence:"上证分时记录为"+clauses.join("，")+"。"};
  return {sentence:stop(clauses.slice(0,group==="themes"?2:1).join("，") || f.label)};
}

function evidenceFor(rule:PlaybookRule,facts:ViewFact[],question:string) {
  const dims=dimensionsFor(rule), selected:ViewFact[]=[];
  function use(f:ViewFact|undefined) { if(f && !selected.includes(f) && selected.length<3) selected.push(f); }
  use(pickFact(dims[0],facts,question));
  if (/亏钱效应|领跌|补跌/.test(question) && dims.includes("emotion")) {
    use(find(facts,"money_effect_median_ret") ?? find(facts,"intraday-feedback"));
    const tail=find(facts,"day-facts");
    if(tail?.text.includes("跌幅至少 5%")) use(tail);
    if(dims.includes("breadth")) use(pickFact("breadth",facts,question));
  }
  if(dims[0]==="breadth" && /机会|热闹/.test(question)) use(find(facts,"limit_up_count"));
  if(/再封|封板被打开/.test(question)) use(find(facts,"day-session-events"));
  if(/首板/.test(question) && /溢价/.test(question)) use(find(facts,"money_effect_median_ret") ?? find(facts,"intraday-feedback"));
  if(/下午|午后/.test(question) && /封住|封板|炸板/.test(question)) use(find(facts,"day-path"));
  const themeQuestion=dims[0]==="themes" || /同题材.{0,20}(扩散|多只|跟涨|续板|延续)/.test(question);
  for(const g of dims.slice(1)) {
    if(g==="themes" && !themeQuestion) continue;
    if(g==="leaders" && dims[0]==="breadth" && !/个股|前排|高标|龙头/.test(question)) continue;
    // A late, generic dimension is background. Its records stay in the full market evidence.
    if(selected.length>=2 && !metrics.some(([group,pattern])=>g===group && pattern.test(question))) continue;
    use(pickFact(g,facts,question));
  }
  // A price alert records a price event. It cannot identify a news catalyst.
  return selected.filter(f=>!(keyOf(f)==="session-events" && /新催化|消息/.test(question) && !/公告|政策|新闻|发布/.test(f.text)));
}

function nextCondition(rule:PlaybookRule,question:string,selected:ViewFact[]) {
  if(/容量股/.test(question) && /持续/.test(question) && selected.some(f=>keyOf(f)==="turnover"))
    return "下一步看成交居前的这些股票能否持续走强，再判断放出的量有没有形成容量行情";
  if(/新催化|消息/.test(question) && !selected.some(f=>factGroup(f)==="events"))
    return "还要把消息的发布时间和板块里第一批涨停的时间对起来，才能判断这轮上涨有没有共同催化";
  const lines=rule.logic.split(/[。！？；]/).map(s=>s.trim()).filter(Boolean);
  const conditional=lines.find(s=>/如果|一旦|若|只有.+才|当.+时|缩量时|再看盘中表现/.test(s));
  return conditional ?? lines[0] ?? rule.question;
}

export function readMarketThroughMentor(book:MentorPlaybook,facts:ViewFact[]):MarketReadout {
  const rule=orderedReadings(book,facts)[0];
  if (!rule) return {level:"none",headline:book.rules.length?"当日资料尚未覆盖人物的观察条件":"人物资料不足，暂时无法形成个人研判",
    summary:book.rules.length?"可在下方核对已取得的盘面数据，以及手册中仍缺少验证条件的问题。":"可在下方查看市场记录。该人物还缺可核对的方法依据。",
    notice:"仅呈现共用市场记录。",factIds:[]};
  const question=rule.reading?.question || rule.question;
  const selected=evidenceFor(rule,facts,question);
  const details=selected.map(f=>presentMarketFact(f,question));
  const level=methodLevel(rule);
  const note={tested:"依据经过历史核对的人物打法研读盘面。",candidate:"依人物资料归纳的观察方法，尚待独立案例检验。",secondary:"按公开整理资料提出观察问题，缺本人原始决策的独立核对。",contested:"这条方法有与之不一致的历史记录，保留分歧。"}[level];
  const headline=[details[0]?.signal,rule.title].filter(Boolean).join("，");
  const limit=rule.status==="contested"?rule.checks.find(c=>c.result==="counter")?.observed:undefined;
  const breadth=details.find((_,i)=>factGroup(selected[i])==="breadth")?.sign;
  const feedback=details.find((_,i)=>factGroup(selected[i])==="emotion")?.sign;
  const joint=breadth && feedback && breadth!==feedback
    ? breadth>0?"上涨家数占多，但昨天追强的反馈偏弱。":"多数股票下跌，昨天的涨停组却仍有溢价。":"";
  const boundary=rule.limits.split(/[。！？]/).find(s=>/还需|需要|只能提供|不足以|不能直接当成|缺少本人/.test(s));
  return {level,ruleId:rule.id,headline,
    summary:details.map(d=>d.sentence).join("")+" "+joint+stop(nextCondition(rule,question,selected))+(limit?" 历史核对中，"+stop(limit):""),
    notice:note+(boundary?" "+stop(boundary):""),factIds:selected.map(f=>f.id)};
}

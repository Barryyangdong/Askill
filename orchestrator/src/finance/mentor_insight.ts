import { buildMethodReadings, matchingRuleCases, ruleDescription, type RuleStatus } from "./mentor_method_rules.ts";
import { anchorsQuote, caseActionLabel, caseDisclosureDay, isHoldingsSnapshot, packEvidenceAtClose } from "./mentor_pack_evidence.ts";
import {methodMarketContext,readMethodStockBars} from "./mentor_method_market.ts";
import { ServiceError, type ServiceContext } from "../service.ts";
import type { MentorCase, MentorPack } from "./mentors.ts";
import { archiveMeasurements, compareMentorCases, type ArchiveMarketDay } from "./mentor_case_comparison.ts";
import { sharedArchiveMarketDay } from "./mentor_archive_market.ts";
import { emptyFrame, marketFrame, selectedCloseDate, type MarketFrame } from "./mentor_insight_market.ts";
import { buildMentorPlaybook, type MentorPlaybook } from "./mentor_playbook.ts";
import { fillMentorMarketWindow, readMentorMarketWindow, type MentorMarketWindow } from "./mentor_market_window.ts";
import { applyClosePlaybook, type CloseRuleApplication } from "./mentor_close_playbook.ts";
import { tradeWindow } from "./shortline/history.ts";
import type { Direction } from "./shortline/verify_metrics.ts";

export interface InsightEvidence {
  id:string; kind:"market"|"behavior"|"quote"|"case"; title:string; text:string;
  source:string; date:string; url?:string; archivePath?:string; caseId?:string;
  origin?:"firsthand"|"secondary"|"unconfirmed"; originalExcerpt?:string;
}
export interface InsightClaim { title:string; text:string; evidenceIds:string[] }
export interface InsightCondition { metric:string; direction:Direction; reason:string }
export interface MentorInsight {
  mentorId:string; mentorName:string; version:string; date:string; asOf:string;
  status:"ready"|"partial"|"unavailable"; headline:string; summary:string;
  observations:InsightClaim[]; counterpoints:InsightClaim[]; evidence:InsightEvidence[];
  reasoning?:InsightClaim;
  closeVerdict?:{judgment:InsightClaim;focus:InsightClaim;reversal:InsightClaim};
  closeVoice?:"editorial";
  playbook:MentorPlaybook; playbookApplications:CloseRuleApplication[]; marketWindow?:MentorMarketWindow;
  methodRules:{methodId:string;title:string;status:RuleStatus;description:string;evidenceIds:string[]}[];
  conditions:InsightCondition[]; gaps:string[]; hintedCaseIds:string[];
}
const percent = (n:number) => n.toFixed(2)+"%";

/** Deterministic, point-in-time evidence bundle; chat is grounded separately in this same bundle. */
export function buildMentorInsight(pack:MentorPack,date:string,frame:MarketFrame,window?:MentorMarketWindow, now=new Date(),shared?:ArchiveMarketDay):MentorInsight {
  const own = pack.cases.find(c=>c.date===date && c.scene);
  const comparable = shared?.date===date ? shared : undefined;
  const archive = own ?? comparable;
  const eligible = pack.cases.filter(c=>caseDisclosureDay(c)<=date && c.date<date);
  const allActionsKnownBy = pack.cases.map(caseDisclosureDay).sort().at(-1);
  const archiveMode = !!archive?.scene;
  const closeMs = Date.parse(date+"T15:00:00+08:00"), lastMs = Date.parse(date+"T23:59:59.999+08:00");
  const sameDaySnapshots = frame.fetchedAt.map(s=>Date.parse(s)).filter(t=>t>=closeMs && t<=lastMs && t<=now.getTime());
  const endMs = archiveMode ? closeMs : Math.max(closeMs,...sameDaySnapshots);
  const insight:MentorInsight = {mentorId:pack.id,mentorName:pack.name,version:pack.version,date,asOf:new Date(endMs).toISOString(),
    playbook:buildMentorPlaybook(pack,new Date(endMs).toISOString()),playbookApplications:[],...(window && {marketWindow:window}),
    methodRules:[],status:"unavailable",headline:"这一天的短线结构尚待核实",summary:"",observations:[],counterpoints:[],conditions:[],evidence:[],
    gaps:[...frame.gaps],hintedCaseIds:[]};
  const record = (key:string,e:Omit<InsightEvidence,"id">) => {
    const id = pack.id+"/"+key;
    if (!insight.evidence.some(v=>v.id===id)) insight.evidence.push({id,...e});
    if (e.caseId && !insight.hintedCaseIds.includes(e.caseId)) insight.hintedCaseIds.push(e.caseId);
    return id;
  };
  const market = (key:string,title:string,text:string,source:string,day=date) =>
    record("market/"+day+"/"+key,{kind:"market",date:day,title,text,source});
  const addCase = (item:MentorCase,details:string) => record("case/"+item.id, {kind:"case",title:item.date+" 收盘案例",date:item.date,
    text:[details,`${item.nextDate} ${caseActionLabel(item)}：${item.reveal.summary}`].filter(Boolean).join("。"),
    source:item.reveal.sources.join("；"),url:item.reveal.sourcePosts?.[0]?.url,...(item.reveal.sourcePosts?.[0]?.archivePath && {archivePath:item.reveal.sourcePosts[0].archivePath}),caseId:item.id});

  const breadthArchive = own?.evidenceType==="author_post" && comparable?.scene ? comparable : archive;
  const facts = breadthArchive?.scene ? archiveMeasurements(breadthArchive) : null;
  const breadth = facts ? facts.breadth : frame.breadth;
  const feedback = facts ? facts.premium : frame.feedback;
  const feedbackLabel = facts ? "昨日近涨停组平均涨幅" : "昨日涨停股今日涨幅中位数";
  const population = facts ? "历史涨跌幅样本" : "沪深京收盘样本";
  const factsIds:string[] = [];
  if (breadth!==null) factsIds.push(market("breadth","市场广度",`${population}中上涨占涨跌家数的 ${percent(breadth)}，分母剔除平盘。`,
    facts ? breadthArchive!.scene!.metrics.find(m=>m.key==="up")!.source : frame.sources.cn_market_breadth_history));
  if (feedback!==null) factsIds.push(market("feedback",feedbackLabel,feedbackLabel+" "+percent(feedback),
    facts ? breadthArchive!.scene!.metrics.find(m=>m.key==="premium")!.source : frame.sources.cn_shortline_daily));
  const index = archive?.scene?.metrics.filter(m=>["indexOpen","indexHigh","indexLow","indexClose"].includes(m.key)) ?? [];
  if (index.length) {
    const text=index.map(m=>m.label+" "+m.value+m.unit).join("，")+"。";
    const id=market("index-ohlc","上证指数日线",text,[...new Set(index.map(m=>m.source))].join("；"));
    insight.observations.push({title:"上证指数日线",text,evidenceIds:[id]});
  }
  const position = pack.cases.find(c=>c.date===date)?.positionPct ?? null;
  const knownMethods = pack.methods.filter(m=>packEvidenceAtClose(m.quoteDate,date));
  const positionId = position===null || !knownMethods.some(m=>m.rule?.input==="position") ? undefined : record("position/"+date,{kind:"behavior",date,title:"历史收盘仓位",text:`${position}%`,source:"人物资料包 · 收盘仓位"});
  insight.methodRules = buildMethodReadings(pack,date,{breadth,premium:facts ? feedback : null,position},{
    breadth:factsIds.find(id=>id.endsWith("/breadth")),premium:facts ? factsIds.find(id=>id.endsWith("/feedback")) : undefined,position:positionId});
  const marketBasis = factsIds.length>0;
  const broad = breadth===null ? null : breadth>=50;
  const kept = feedback===null ? null : feedback>0;
  const marketState = breadth===null ? "" : breadth>50 ? "上涨股多于下跌股"
    : breadth===50 ? "涨跌家数持平" : "下跌股多于上涨股";
  const group = facts ? "昨日近涨停股" : "昨日涨停股";
  const groupState = feedback===null ? "" : group+(feedback>0 ? "整体继续上涨" : feedback===0 ? "整体涨幅为零" : "整体回落");
  if (marketBasis) insight.headline = [marketState,groupState].filter(Boolean).join("，");
  insight.summary = marketBasis ? [
    breadth===null ? "全市场涨跌家数暂缺" : `在有涨跌的股票里，今天上涨的占 ${percent(breadth)}`,
    feedback===null ? `${group}今天的表现暂缺` : facts ? `${group}今天平均涨跌幅为 ${percent(feedback)}`
      : `${group}今天涨跌幅的中位数为 ${percent(feedback)}`,
  ].join("。")+"。" : "当前没有足够的同日数据可判断市场广度和昨日强势股的表现。";
  if (index.length && !marketBasis) {
    insight.headline = "上证指数日线已收盘";
    insight.summary = insight.observations[0].text+"市场广度与昨日强势股反馈缺少同日记录。";
  }
  if (marketBasis) insight.observations.push({title:"盘面里的两组股票",text:[
    breadth===null ? "市场广度缺失" : `上涨占涨跌家数 ${percent(breadth)}`,
    feedback===null ? "强势股反馈缺失" : `${feedbackLabel} ${percent(feedback)}`].join("；")+"。",evidenceIds:[...factsIds]});

  // This statistic was built from the entire archive. Historical replays cannot cite it early.
  if (pack.behavior && allActionsKnownBy && date>=allActionsKnownBy && (!pack.archiveEvidence || (pack.referenceProfile && packEvidenceAtClose(pack.referenceProfile.asOf,date)))) {
    const b = pack.behavior;
    const id = record("behavior/"+pack.version,{kind:"behavior",date:pack.archiveEvidence ? pack.referenceProfile!.asOf : allActionsKnownBy,title:b.title,
      text:[b.scope,...b.metrics.map(m=>m.label+" "+m.value+"；"+m.comparison),b.interpretation].join("\n"),source:b.source});
    const preference = b.metrics.find(m=>m.label.includes("近涨停")) ?? b.metrics[0];
    insight.observations.push({title:pack.archiveEvidence ? b.title : "公开成交里的选股倾向",text:preference
      ? preference.label+" "+preference.value+"（"+preference.comparison+"）。" : b.scope,evidenceIds:[id,...factsIds.slice(-1)]});
  }
  // For the reviewed profile the linkage is from each editorial hypothesis to a dated original quote.
  // New profiles have their own methods and do not inherit this person's market priorities.
  const themeMethod = feedback===null ? undefined : knownMethods.find(m=>m.marketEvidenceNeeds?.includes("theme_followthrough"));
  const matched = insight.methodRules.find(r=>r.status==="matched");
  const method = themeMethod ?? knownMethods.find(m=>m.id===matched?.methodId) ?? knownMethods[0];
  const speech = pack.quotes.filter(q=>q.origin !== "secondary" && !isHoldingsSnapshot(q.text) && packEvidenceAtClose(q.date,date));
  if (!speech.length) {
    const snapshot=pack.quotes.filter(q=>isHoldingsSnapshot(q.text) && packEvidenceAtClose(q.date,date)).sort((a,b)=>b.date.localeCompare(a.date))[0];
    if (snapshot) record("snapshot/"+snapshot.date,{kind:"behavior",date:snapshot.date,title:"持仓截图整理",
      text:snapshot.text,source:"持仓截图整理 · "+snapshot.source,url:snapshot.url});
  }
  const quote = method ? speech.find(q=>anchorsQuote(method,q))
    : [...speech].sort((a,b)=>b.date.localeCompare(a.date))[0];
  if (quote) {
    const id = record(method ? "method-quote/"+method.id : "quote/"+quote.date,{kind:"quote",origin:"firsthand",date:quote.date,title:method?.title??"人物原话",text:quote.text,source:quote.source,url:quote.url,...(quote.archivePath && {archivePath:quote.archivePath})});
    insight.observations.push({title:method?.title??"同期人物表达",text:method?.principle??quote.text,evidenceIds:[id]});
  }
  for (const available of knownMethods) {
    if (available===method) continue;
    const original=speech.find(item=>anchorsQuote(available,item));
    if (original) record("method-quote/"+available.id,{kind:"quote",origin:"firsthand",date:original.date,title:available.title,
      text:original.text,source:original.source,url:original.url,...(original.archivePath && {archivePath:original.archivePath})});
  }

  if (archiveMode) {
    const hits = compareMentorCases(breadthArchive!,eligible);
    const first = hits[0];
    const opposite = first && hits.find(h=>h.item.evidenceType===first.item.evidenceType && h.item.reveal.action!==first.item.reveal.action);
    if (first) {
      const id = addCase(first.item,first.common.join("；"));
      insight.observations.push({title:"同口径的历史盘面",text:first.common.join("；")+"。",evidenceIds:[id,...factsIds]});
    } else if (eligible.length) insight.gaps.push("在此前已披露操作的案例中，没有找到同口径的收盘指标足够接近的一天。");
    if (opposite) {
      const id = addCase(opposite.item,opposite.common.join("；"));
      insight.counterpoints.push({title:"接近的盘面出现了另一种动作",text:opposite.item.nextDate+" "+caseActionLabel(opposite.item)+"："+opposite.item.reveal.summary,evidenceIds:[id]});
    }
    insight.gaps.push(...archive.scene!.missing.map(g=>g.label+"："+g.reason));
    if (eligible.some(c=>c.evidenceType==="author_post")) insight.gaps.push("作者公开帖中的操作自述按原帖披露时间纳入回放，账户仓位以当时公开的内容为准。");
    if (eligible.some(c=>c.evidenceType!=="author_post")) insight.gaps.push("交割单按实际成交日事后重建。原帖披露时间未逐笔核实，历史动作仅作回放对照。");
  } else {
    // Modern feedback is a median for limit-up stocks; archive feedback is a mean
    // for a different universe. Only the breadth ratio has a shared definition.
    if (frame.breadth !== null && eligible.length) {
      const todayBreadth = frame.breadth;
      const matches = eligible.flatMap(item => {
        const historical = archiveMeasurements(item).breadth;
        if (historical === null || item.reveal.action === "unknown") return [];
        const distance = Math.abs(todayBreadth - historical);
        return distance <= 15 ? [{item, historical, distance}] : [];
      }).sort((a,b)=>a.distance-b.distance || b.item.date.localeCompare(a.item.date));
      const first = matches[0];
      if (first) {
        const sameKind = matches.filter(row=>row.item.evidenceType===first.item.evidenceType);
        const opened = sameKind.filter(row=>row.item.reveal.action==="open").length;
        const action = first.item.evidenceType==="author_post" ? "作者自述次日买入" : "次日新开仓";
        const text = `按上涨家数占涨跌家数的比例筛选，今日为 ${percent(todayBreadth)}。历史收录样本中有 ${sameKind.length} 天相差不超过 15 个百分点且次日动作已知，其中 ${opened} 天${action}。样本仅按市场广度筛选，历史行情覆盖的股票范围可能不同。`;
        const id = record("behavior/breadth-history/"+date,{kind:"behavior",date,title:"按市场广度筛选的历史动作",text,
          source:"人物资料包 · 历史收盘涨跌家数与次日已披露操作"});
        const example = addCase(first.item,`历史收盘广度 ${percent(first.historical)}`);
        insight.observations.push({title:"市场广度接近时的历史动作",text,evidenceIds:[id,example,...factsIds.filter(key=>key.endsWith("/breadth"))]});
        const opposite = sameKind.find(row=>row.item.reveal.action!==first.item.reveal.action);
        if (opposite) {
          const other = addCase(opposite.item,`历史收盘广度 ${percent(opposite.historical)}`);
          insight.counterpoints.push({title:"广度接近也出现过不同动作",text:opposite.item.nextDate+" "+caseActionLabel(opposite.item)+"："+opposite.item.reveal.summary,evidenceIds:[other,id]});
        }
      } else {
        insight.gaps.push("历史收录样本中，没有找到广度相差不超过 15 个百分点且次日动作已知的案例。");
      }
    }
    if (frame.promotion!==null || frame.broken!==null || frame.height!==null) {
      const text = [frame.promotion===null ? "" : "首板晋级率 "+percent(frame.promotion*100),
        frame.broken===null ? "" : "炸板率 "+percent(frame.broken*100),frame.height===null ? "" : "最高 "+frame.height+" 板"].filter(Boolean).join("，");
      const id=market("ladder","接力梯队与封板质量",text,frame.sources.cn_shortline_daily);
      insight.observations.push({title:"接力有没有跟上",text,evidenceIds:[id]});
    }
    if (frame.theme) {
      const id=market("themes","收盘涨停题材",frame.theme,frame.sources.cn_shortline_themes);
      insight.observations.push({title:"当日题材分布",text:frame.theme+"。同一标的可有多个标签。",evidenceIds:[id]});
    }
    if (frame.turnover!==null) market("amount","沪深京成交额",(frame.turnover/1e8).toFixed(2)+" 亿元",frame.sources.cn_market_breadth_history);
    if (frame.dragon) market("dragon","已公布的龙虎榜",frame.dragon,frame.sources.cn_review_dragon);
    for (const item of frame.reviewEvidence) market(item.key,item.title,item.text,item.source,item.date);
    insight.gaps.push(...frame.reviewGaps);
    if (feedback!==null) insight.conditions.push({metric:"money_effect_median",direction:kept ? "down":"up",reason:kept
      ? "若昨日涨停组反馈中位数下行，重新检验强势股延续性。" : "若昨日涨停组反馈中位数回升，复核强势股反馈偏弱的判断。"});
    if (frame.broken!==null) insight.conditions.push({metric:"broken_rate",direction:"down",reason:"若炸板率下降，观察封板分歧是否同步缓和。"});
  }
  const counterMethod = knownMethods.find(m=>m.id===matched?.methodId) ?? method;
  const counter = counterMethod?.counter;
  if (!insight.counterpoints.length && counter) {
    const example = eligible.find(c=>c.id===counter.caseId);
    if (example) {
      const id=addCase(example,counter.note);
      insight.counterpoints.push({title:"人物方法的反例",text:counter.note,evidenceIds:[id]});
    }
  }
  if (counterMethod?.rule && matched) {
    const comparable = matchingRuleCases(eligible,counterMethod.rule).filter(c=>c.reveal.action!=="unknown");
    if (comparable.length>=3) {
      const opened = comparable.filter(c=>c.reveal.action==="open").length;
      const text = `在此前满足「${ruleDescription(counterMethod.rule)}」且能核实次日动作的 ${comparable.length} 个样本中，${opened} 天仍开了新仓，${comparable.length-opened} 天没有新开仓。`;
      const evidenceDay = comparable.map(caseDisclosureDay).sort().at(-1)!;
      const id = record("behavior/method/"+counterMethod.id+"/"+evidenceDay,{kind:"behavior",date:evidenceDay,title:counterMethod.title+" · 历史动作",
        text,source:"人物资料包 · 同口径的历史收盘样本与次日操作记录"});
      insight.counterpoints.unshift({title:"核对方法条件与已披露动作",text,evidenceIds:[id,...matched.evidenceIds]});
    }
  }
  if (!insight.counterpoints.length && broad!==null && kept!==null && broad!==kept) {
    insight.counterpoints.push({title:"两个口径给出了不同方向",text:"上涨家数衡量全市场广度，昨日强势股反馈衡量特定样本；两个方向的差异需要分别跟踪。",evidenceIds:factsIds});
  }
  if (pack.referenceProfile && packEvidenceAtClose(pack.referenceProfile.asOf,date)) {
    const ref=pack.referenceProfile;
    const text = [
      "以下为二手整理的观察假设；条件数值和相对评分属于整理者的规则设计。",
      "改判条件："+ref.invalidation,
      ...ref.rules.map(r => [r.title, r.observation, "适用条件："+r.condition, r.reversal && "改判条件："+r.reversal,
        r.limits, r.weight !== undefined && "整理评分："+r.weight].filter(Boolean).join(" · ")),
    ].join("\n");
    const id=record("reference/"+ref.asOf,{kind:"behavior",origin:"secondary",date:ref.asOf,title:pack.name+"的观察方法",text,source:"公开资料整理",url:ref.url});
    if (ref.metrics.length) record("reference-stats/"+ref.asOf,{
      kind:"behavior",origin:"secondary",date:ref.asOf,title:pack.name+"的整理样本统计",
      text:[ref.scope,...ref.metrics.map(m=>m.label+"："+m.value)].join("\n"),source:"公开资料整理 · 汇总统计",url:ref.url,
    });
    insight.observations.push({title:"个股观察条件",text:pack.summary,evidenceIds:[id]});
  }
  const methodContext=methodMarketContext(pack,date,archiveMode ? emptyFrame() : frame);
  for (const item of methodContext.evidence) market(item.key,item.title,item.text,item.source);
  insight.gaps.unshift(...methodContext.gaps);
  const hasMentorBasis = insight.evidence.some(e=>e.kind==="behavior" || e.kind==="quote" || e.kind==="case");
  if (!hasMentorBasis)
    insight.gaps.push("截至所选日尚无可核验的人物材料，当前仅展示盘面事实。");
  if (!archiveMode && pack.cases.some(c=>c.scene?.metrics.some(m=>m.key==="premium")))
    insight.gaps.push("人物历史案例用近涨停组平均涨幅，近期复盘用昨日涨停组中位数；二者分开呈现。");
  // A close can be complete even when no older case matches. The notes explain these separately.
  const incomplete = breadth===null || feedback===null || !hasMentorBasis || frame.gaps.length>0 ||
    (!archiveMode && (frame.promotion===null || frame.broken===null || frame.theme===null));
  insight.status = !marketBasis && !index.length ? "unavailable" : incomplete ? "partial":"ready";
  applyClosePlaybook(insight);
  return insight;
}

export async function mentorInsight(ctx:ServiceContext,pack:MentorPack,requested?:string,signal=AbortSignal.timeout(60_000),refresh=false) {
  const date=await selectedCloseDate(ctx,requested,signal);
  const archive = sharedArchiveMarketDay(ctx.repoRoot,date);
  if (archive || pack.cases.some(c=>c.date===date && c.scene)) return buildMentorInsight(pack,date,emptyFrame(),undefined,undefined,archive);
  const frame=await marketFrame(ctx,date,signal,refresh);
  readMethodStockBars(ctx,frame,pack,date);
  if (!Object.keys(frame.sources).length && requested) {
    const calendar=await tradeWindow(ctx,date,2,signal);
    if (!calendar.targetPresent) throw new ServiceError("bad_query","这一天没有可核验的交易日或收盘档案。");
  }
  if (refresh) await fillMentorMarketWindow(ctx,date,signal);
  return buildMentorInsight(pack,date,frame,readMentorMarketWindow(ctx,date,Date.now()));
}

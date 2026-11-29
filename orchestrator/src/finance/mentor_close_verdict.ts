import type { MentorInsight, InsightClaim } from "./mentor_insight.ts";
import type { PlaybookRule } from "./mentor_playbook.ts";
import { dimensionsFor, presentMarketFact, type MarketReadout } from "./mentor_market_readout.ts";
import type { ViewFact } from "./mentor_view_frames.ts";

type Passage={text:string;facts:ViewFact[]};
type Focus = {point:Passage;forward:string};

/** Only compare continuations when the underlying cohort size is present. */
function themeCohort(table:ViewFact|undefined,except?:string) {
  if (!table) return;
  for (const row of table.text.split(/[；;]/)) {
    const hit=/^\s*(.+?)\s+涨停\s+(\d+)\s*只.*?昨天涨停的\s*(\d+)\s*只，今天\s*(\d+)\s*只继续涨停/.exec(row);
    if (!hit) continue;
    const name=hit[1]!, total=Number(hit[2]), previous=Number(hit[3]), continued=Number(hit[4]);
    if (name===except) continue;
    const first=/首板\s*(\d+)\s*只/.exec(row)?.[1];
    if (previous>0 && continued<=previous && continued<=total && (first===undefined || Number(first)<=total)) {
      const follow=continued===0?"今天一只也没续板":"今天有 "+continued+" 只续板";
      return {name,hasContinuation:continued>0,cohort:name+"昨天涨停的 "+previous+" 只里，"+follow+"。",
        text:name+"今天有 "+total+" 只涨停"+(first===undefined?"":"，其中 "+first+" 只是首板")+"。昨天涨停的 "+previous+" 只里，"+follow+"。"};
    }
  }
}

/** A close is a comparison of observed cohorts, with a falsifiable next-session condition. */
export function buildCloseVerdict(rule:PlaybookRule,methodId:string,facts:ViewFact[],readout:MarketReadout):MentorInsight["closeVerdict"] {
  const observed=readout.factIds.flatMap(id=>facts.find(f=>f.id===id) ?? []);
  if (!observed.length || readout.ruleId!==rule.id) return;
  const question=rule.reading?.question ?? rule.question;
  const key=(name:string)=>facts.find(f=>f.id.endsWith("/"+name));
  const sentence=(f:ViewFact)=>presentMarketFact(f,question).sentence;
  const say=(f:ViewFact,text:string):Passage=>({text,facts:[f]});
  const [axis]=dimensionsFor(rule);
  const feedback=key("feedback"),table=key("theme-structure"),theme=themeCohort(table);
  const median=feedback && /昨日涨停股今日涨幅中位数\s*([+-]?[\d.]+)%/.exec(feedback.text);
  const typical=median && feedback ? say(feedback,"昨天涨停的股票，今天收盘涨幅中位数是 "+median[1]+"%。"+
    (Number(median[1])>0?"从这批票的收盘价看，隔日仍有溢价。":Number(median[1])<0?"这批票的隔日反馈偏弱。":"这批票的典型表现是收平。")) : undefined;
  const breadth=key("breadth-counts"),counts=breadth && /上涨\s*(\d+)\s*家，下跌\s*(\d+)\s*家/.exec(breadth.text);
  const broad=breadth && counts ? say(breadth,"全市场上涨 "+counts[1]+" 家、下跌 "+counts[2]+" 家。"+
    (Number(counts[1])>Number(counts[2])?"上涨机会分布得比较广。":Number(counts[1])<Number(counts[2])?"走弱的股票更多，少数强股容易让人高估机会。":"上涨和下跌各占一半。")) : undefined;
  const topic=theme && table ? say(table,theme.text+(theme.hasContinuation?"昨天这批里确有股票接上。仅凭这批样本，整个题材的持续性还下不了结论。":"今天新封的票带来了热度，昨天这批没把板接下去。仅凭昨天这批，还不能判断整个板块都缺承接。")):undefined;
  const themeNext=theme ? "下个交易日看"+theme.name+"今天封住的这批票。"+
    (theme.hasContinuation?"如果前排转弱、同组也跟着掉队，就要下调对接力持续性的判断。":"如果前排还能封住、同组也连续跟上，再把一次扩散上调为有接力的方向。") : undefined;
  let judgment:Passage;
  let focus:Focus;
  const hasHandover=/换手.{0,16}接|接手|隔日接力/.test(question);
  if (hasHandover) {
    const first=observed[0]!;
    judgment=typical ?? topic ?? say(first,sentence(first)+"从这些收盘读数，还看不出谁在换手时得到承接。");
    const focusPoint=topic && judgment!==topic ? topic : say(first,topic?
      "还要跟踪这批封板股开板以后的成交和价格，才能分清换手时有没有人接。":
      "仅凭收盘总数还分不清具体方向。要把同一题材里昨天封住的股票逐只对照今天的回报，再判断换手时有没有承接。");
    focus={point:focusPoint,forward:"下个交易日盯住"+(theme?theme.name:"同题材")+"今天封住的这批。如果开板换手后还能封回、同组也有股票接上，再调高对接力的判断。若一开板就持续回落，就继续对追强的反馈保持谨慎。"};
  } else if (axis==="themes" && /接力|延续/.test(question) && topic && theme && themeNext) {
    judgment=topic;
    const peer=themeCohort(table,theme.name);
    focus={point:say(table!, (peer?peer.cohort:"")+"比较题材时要看昨天那批股票延续了多少。只数有限，先观察谁能连续带动同组走强。"),
      forward:themeNext};
  } else if (/首板/.test(question) && /溢价/.test(question) && typical) {
    judgment={text:typical.text+"这是所有昨日涨停股的表现，单独做首板能拿到多少还要拆开看。",facts:typical.facts};
    const pool=key("broken-pool"),broken=pool && /炸板数\s*(\d+)只/.exec(pool.text);
    focus={point:pool && broken?say(pool,"今天有 "+broken[1]+" 只炸板。这些没封住的票也要跟踪隔日回报，才能把打首板的代价算进来。"):
      say(feedback!,"先把昨日首板单独分组，再对照炸板股的收盘和隔日回报。现有合计数还分不开这两种结果。"),
      forward:"如果下一批首板封住后也普遍低开、开板的票又不能收回，就要下调对首板隔日回报的预期。"};
  } else if (/亏钱效应|领跌|补跌/.test(question) && typical) {
    judgment=typical;
    const loss=key("facts"),tail=loss && /昨日涨停股有反馈\s*(\d+)只；昨日涨停股跌幅至少\s*5%\s*(\d+)只/.exec(loss.text);
    focus={point:loss && tail ? say(loss,"有反馈的 "+tail[1]+" 只昨日涨停股里，跌幅至少 5% 的有 "+tail[2]+" 只。"+
      (Number(tail[2])>0?"把这些重挫的票单独盯住，才能分清风险是集中在少数股票，还是正在扩散。":"这批票暂时看不到这一档的损失，后续仍要跟踪领跌股。")):
      say(feedback!,"这个中位数看不到最弱的那一端，还要单独核对领跌股。"),
      forward:"如果原先抗跌的强股也加入急跌，再判断亏钱效应已经扩散。若领跌股止住而强股继续有溢价，就保留局部强势的判断。"};
  } else if (axis==="index" && /成交|容量|量能/.test(question) && key("index") && key("turnover")) {
    const idx=key("index")!, ranked=key("turnover")!;
    judgment=say(idx,sentence(idx)+"这些成交能不能托住趋势，要回到成交活跃的股票上核对。");
    focus={point:say(ranked,sentence(ranked)+"这些股票可以拿来跟踪大额成交之后，价格还能不能走强。"),
      forward:"如果成交额仍居前的股票接连转弱，即使全市场成交活跃，也要下调对容量行情的判断。"};
  } else if (axis==="breadth" && broad) {
    judgment=broad;
    const sample=typical ?? (topic && say(table!,theme!.text));
    focus={point:sample?{text:sample.text+"这只能说明市场给过怎样的机会，具体目标还要对照事先写下的条件。",facts:sample.facts}:
      say(breadth!,"逐个目标核对入选条件。仅凭涨跌家数，还不能判断哪些股票在计划内。"),
      forward:"若原来列入观察的股票都达不到事先写好的条件，即便盘面仍然热闹，也应把这些机会留在观察名单里。"};
  } else {
    // Preserve the specific question when only part of its evidence is available.
    // Never infer an intraday fill, order-book change or trader action from closing totals.
    const first=observed[0]!,second=observed[1];
    let importance:string,condition:string;
    if (axis==="events" || /新催化|消息/.test(question)) {
      importance="同题材有股票涨停，只能先记下市场的反应；解释催化还要核对消息公布的时间和首批响应的股票。";
      condition="若查到消息在上涨之后才公布，或同题材始终只有个别股票走强，就应撤回由这条消息带动一批股票的解释。";
    } else if (/三板|逐级/.test(question)) {
      importance="还要把低位晋级和高位晋级分开。少数股票走得很高，不能说明各层接力都顺畅。";
      condition="若低位仍有新板，而昨天的二板、高位板接连晋级失败，就把原先的接力判断收窄到低位。";
    } else if (/再封/.test(question) && /缩量|昨天的量|成交量追上/.test(question)) {
      importance="再封成功只是收盘结果。如果昨天本来就缩量，仅仅超过昨天的成交还不能确认承接有力。";
      condition="若回封时只超过昨天的低成交量，同板块也没有呼应，就继续保留对回封质量的疑问。";
    } else if (/再封|封板被打开/.test(question)) {
      importance="收盘封住只能确认最终结果。要评价再次封板的质量，还得对照那一刻的成交、此前的量和同组表现。";
      condition="若再次封板时成交接不上，随后又被打开、同组也走弱，就放下这次回封已得到支持的判断。";
    } else if (/早盘冲在前|强股是谁|原先的强股/.test(question)) {
      importance="把领涨股和同组股票放在一起看。单只股票先封住，只能说明它抢先走强。";
      condition="若原先抢先的股票失去领先，同组转而跟随另一只强股，就把带队观察对象换过去。";
    } else if (/下午|指数回落/.test(question)) {
      importance="指数的收盘位置只能交代背景。要看板的韧性，还要对照指数回落时早盘封住的股票有没有一起开板。";
      condition="如果指数回落时原来封住的股票成批开板，回升时也封不回去，就下调对封板质量的判断。";
    } else if (/阴线|长上影/.test(question)) {
      importance="判断修复要把核心股和同板块的表现对起来。只看到个股拉回，板块是否修复还要留待核对。";
      condition="若个股拉回后核心股和同板块都跟上，再上调对整组修复的判断；若只有个股反弹，继续按个别表现看。";
    } else if (hasHandover || axis==="themes") {
      importance="看同一批股票隔日的反馈。仅凭全市场收盘统计，题材里究竟哪些股票接上了仍待核对。";
      condition="若前排保持强势，同一题材里昨天封住的股票也接连走强，才把判断上调为有持续接力。";
    } else {
      importance=rule.logic.split(/[。；]/).find(s=>s.trim()) ?? rule.question;
      condition="下个交易日继续核对这个条件。"+question+"条件未出现前，这条方法只能保留为观察。";
    }
    judgment=say(first,sentence(first)+" "+importance);
    const specific=second && second!==first ? sentence(second) : "";
    focus={point:say(second ?? first,specific+question),forward:condition};
  }
  function claim(title:string,p:Passage):InsightClaim {
    return {title,text:p.text,evidenceIds:[methodId,...new Set(p.facts.map(f=>f.id))]};
  }
  return {judgment:claim("收盘判断",judgment),focus:claim("重点观察",focus.point),
    reversal:claim("什么情况会改判",{text:focus.forward,facts:focus.point.facts})};
}

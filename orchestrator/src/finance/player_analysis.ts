import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ledgerList, safePath, ServiceError, type ServiceContext } from "../service.ts";
import { registerView } from "../views.ts";
import { comparePlayers, analyzePlayers, complete, stockHistory, type PlayerOptions } from "./player_analysis_metrics.ts";
import { invalid, normalizePlayerImport, type PlayerImport } from "./player_analysis_import.ts";
import { recognizeScreenshot, reviewScreenshot } from "./player_screenshot.ts";
import { declareDocKind, userStore } from "../user_store.ts";

type Match = Pick<PlayerImport,"matchId"|"matchName"|"divisionId"|"divisionName"> & {dates:string[]};
type Version = {revision:number; importedAt:string};
interface MembershipResult {userId:string;checkedAt:string;matches:{matchId:string;name:string;spmatchSeq?:string}[]}
/** `created`:建立时刻(毫秒,带小数,同一毫秒建的也分得出先后) */
type Preview = {data:PlayerImport; digest:string; expires:number; generation:string; baseRevision:number; created:number};
const limitBytes = 8 * 1024 * 1024;
/**
 * 导入预览:一份一个文档 `<数据目录>/player-analysis/previews/<编号>.json`,「预览 → 确认」可以落在不同服务进程。
 * 含选手持仓,不外传;10 分钟(且不晚于参赛核验到期)作废,每个使用者最多留 8 份,新的挤掉最旧的。
 */
const PREVIEW_KIND = "player-preview";
declareDocKind(PREVIEW_KIND, { dir: "player-analysis/previews", sealed: true, maxBytes: limitBytes + 64 * 1024 });
const MAX_PREVIEWS = 8;
const PREVIEW_MS = 10 * 60_000;
const parsePreview = (body:string|null|undefined):Preview|null => {
  if (!body) return null;
  try { const p=JSON.parse(body) as Preview; return p && typeof p.digest==="string" && typeof p.expires==="number" && p.data ? p : null; } catch { return null; }
};

/** 读一份预览:没有、过期都当没有(过期的顺手删掉) */
async function readPreview(ctx:ServiceContext, id:string):Promise<Preview|null> {
  const docs=userStore(ctx.dataRoot).docs;
  let p:Preview|null;
  try { p=parsePreview((await docs.get(PREVIEW_KIND,id))?.body); } catch { return null; }
  if (p && p.expires<=Date.now()) { await docs.remove(PREVIEW_KIND,id).catch(()=>false); return null; }
  return p;
}

/** 存一份预览:先清掉过期的,再挤掉最早建的,腾到能放下这一份 */
async function savePreview(ctx:ServiceContext, id:string, p:Preview):Promise<void> {
  const docs=userStore(ctx.dataRoot).docs;
  const now=Date.now();
  const kept:{id:string;at:number}[]=[];
  const doomed:string[]=[];
  for (const d of await docs.readAll(PREVIEW_KIND)) {
    const old=parsePreview(d.body);
    if (!old || old.expires<=now) doomed.push(d.id);
    else kept.push({id:d.id,at:typeof old.created==="number"?old.created:d.updatedAt});
  }
  kept.sort((a,b)=>a.at-b.at);
  while (kept.length>=MAX_PREVIEWS) doomed.push(kept.shift()!.id);
  if (doomed.length) await docs.removeMany(PREVIEW_KIND,doomed);
  await docs.put(PREVIEW_KIND,id,JSON.stringify(p));
}
// Cache one immutable analysis only; the grant and current watch/follow lists are read on every request.
let recentAnalysis: {key:string; json:string} | undefined;
let recentHistory: {key:string; days:PlayerImport[]} | undefined;

function withStore<T>(ctx:ServiceContext, write:boolean, work:(db:DatabaseSync|null)=>T):T {
  // Ownership of snapshots created before enrollment checks cannot be inferred.
  const file = safePath(ctx,"player-analysis","member-store.sqlite");
  for (const suffix of ["-journal","-wal","-shm"]) safePath(ctx,"player-analysis","member-store.sqlite"+suffix);
  if (!write && !fs.existsSync(file)) return work(null);
  if (write) fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});
  const db = new DatabaseSync(file,{readOnly:!write});
  try {
    db.exec("PRAGMA busy_timeout=4000");
    if (write) {
      db.exec(`BEGIN IMMEDIATE;
        CREATE TABLE IF NOT EXISTS binding(id INTEGER PRIMARY KEY CHECK(id=1), userId TEXT NOT NULL,
          checkedAt TEXT NOT NULL, matches TEXT NOT NULL, generation TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS snapshots(
          matchId TEXT NOT NULL, matchName TEXT NOT NULL, divisionId TEXT NOT NULL, divisionName TEXT NOT NULL,
          tradeDate TEXT NOT NULL, revision INTEGER NOT NULL, importedAt TEXT NOT NULL,
          digest TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(matchId,divisionId,tradeDate,revision),
          UNIQUE(matchId,divisionId,tradeDate,digest));
        CREATE TABLE IF NOT EXISTS screenshot_blobs(id TEXT PRIMARY KEY,mime TEXT NOT NULL,image BLOB NOT NULL);
        CREATE TABLE IF NOT EXISTS follows(
          matchId TEXT NOT NULL, divisionId TEXT NOT NULL, playerId TEXT NOT NULL,
          PRIMARY KEY(matchId,divisionId,playerId));`);
    } else db.exec("BEGIN");
    const result = work(db);
    db.exec("COMMIT");
    return result;
  } finally { db.close(); }
}

const freshnessMs = 10 * 60_000;
/** 分析读取的最近交易日数：20 日窗口 + 前一日 + 连续领先的余量 */
export const historyDays = 61;
function membershipOf(db:DatabaseSync|null) {
  const row = db?.prepare("SELECT * FROM binding WHERE id=1").get();
  if (!row) return null;
  const checkedAt = String(row.checkedAt);
  const until = Date.parse(checkedAt)+freshnessMs;
  return {userId:String(row.userId),checkedAt,matches:JSON.parse(String(row.matches)) as MembershipResult["matches"],
    expiresAt:new Date(until).toISOString(),expired:Date.now()>=until,
    canRebind:!db!.prepare("SELECT 1 FROM snapshots LIMIT 1").get(),generation:String(row.generation)};
}
type Membership = NonNullable<ReturnType<typeof membershipOf>>;
function publicBinding(member:Membership|null) {
  if (!member) return null;
  const {generation:_,...publicData}=member;
  return publicData;
}
function authorize(member:Membership|null,matchId:unknown,expected:unknown):Membership {
  if (!member) invalid("请先核验本机绑定账号的参赛资格");
  if (expected!==undefined && expected!==member.userId) invalid("绑定账号已变更，请刷新重试");
  if (member.expired) invalid("参赛核验已过期，请重新核验账号");
  if (!member.matches.some(m=>m.matchId===matchId)) invalid("该账号当前未在此比赛的有效参赛名单中");
  return member;
}

export async function bindPlayerProfile(ctx:ServiceContext,userId:unknown,signal:AbortSignal,
  verify:(id:string,signal:AbortSignal)=>Promise<MembershipResult>) {
  if (typeof userId!=="string" || !/^[1-9]\d{0,15}$/.test(userId)) invalid("请输入有效的数字用户 ID");
  const generation = randomUUID();
  // Clear the cached grant before rechecking so a failed refresh never keeps it alive.
  withStore(ctx,true,db=>{
    const prior=membershipOf(db);
    if (prior && prior.userId!==userId && !prior.canRebind) invalid("本机已有其他账号的导入资料，不能切换账号查看");
    if (prior) db!.prepare("UPDATE binding SET matches='[]',checkedAt=?,generation=? WHERE id=1").run(new Date(0).toISOString(),generation);
  });
  const result=await verify(userId,signal);
  signal.throwIfAborted();
  if (result.userId!==userId || !Array.isArray(result.matches)) invalid("来源未确认此账号的参赛信息");
  return withStore(ctx,true,db=>{
    const prior=membershipOf(db);
    if (prior && prior.generation!==generation) invalid("账号核验已更新，请刷新");
    if ((!prior || prior.userId!==userId) && result.matches.length===0) invalid("该账号没有可核验的进行中比赛");
    const checkedAt=new Date().toISOString();
    db!.prepare("INSERT OR REPLACE INTO binding VALUES(1,?,?,?,?)").run(userId,checkedAt,JSON.stringify(result.matches),generation);
    return {membership:publicBinding(membershipOf(db))};
  });
}

function matchesOf(db:DatabaseSync|null):Match[] {
  if (!db) return [];
  const rows = db.prepare(`SELECT matchId,matchName,divisionId,divisionName,tradeDate,MAX(revision)
    FROM snapshots GROUP BY matchId,divisionId,tradeDate ORDER BY tradeDate DESC, matchId, divisionId`).all();
  const groups = new Map<string,Match>();
  for (const r of rows) {
    const key = JSON.stringify([r.matchId,r.divisionId]);
    if (!groups.has(key)) groups.set(key,{matchId:String(r.matchId),matchName:String(r.matchName),divisionId:String(r.divisionId),divisionName:String(r.divisionName),dates:[]});
    groups.get(key)!.dates.push(String(r.tradeDate));
  }
  return [...groups.values()];
}

function bounded(value:string|undefined, fallback:number, max:number):number {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n<1 || n>max) invalid("分组或版本参数超出范围");
  return n;
}

/** `watch` 是自选股代码(调用方先从台账读好;只看赛事列表时不用传) */
export function readPlayerAnalysis(ctx:ServiceContext,q:Record<string,string>,watch:readonly string[]=[]) {
  return withStore(ctx,false,db=>{
    const bound=membershipOf(db);
    if (q.expectedUserId && q.expectedUserId!==bound?.userId) invalid("绑定账号不符，请刷新重试");
    const matches = bound && !bound.expired ? matchesOf(db).filter(m=>bound.matches.some(x=>x.matchId===m.matchId)) : [];
    if (!q.matchId && !q.divisionId) return {matches,membership:publicBinding(bound)};
    authorize(bound,q.matchId,q.expectedUserId);
    const match = matches.find(m=>m.matchId===q.matchId && m.divisionId===q.divisionId);
    if (!db || !match) throw new ServiceError("not_found","本地没有该赛事赛组的数据");
    const date = q.date || match.dates[0];
    const versions = db.prepare("SELECT revision,importedAt FROM snapshots WHERE matchId=? AND divisionId=? AND tradeDate=? ORDER BY revision DESC").all(q.matchId,q.divisionId,date) as Version[];
    const version = q.revision ? versions.find(v=>v.revision===bounded(q.revision,1,Number.MAX_SAFE_INTEGER))
      : versions.find(v=>!q.asOf || v.importedAt<=q.asOf);
    if (!version) throw new ServiceError("not_found","该日期或版本无快照");
    const lastPublished = String(db.prepare("SELECT MAX(importedAt) AS t FROM snapshots").get()?.t);
    const asOf = q.asOf || (q.revision ? version.importedAt : lastPublished);
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(asOf) || asOf<version.importedAt) invalid("快照截止时间与所选版本不一致");
    if(q.mode==="screenshot"){
      const snapshot=db.prepare("SELECT payload FROM snapshots WHERE matchId=? AND divisionId=? AND tradeDate=? AND revision=?").get(q.matchId,q.divisionId,date,version.revision)!;
      const player=(JSON.parse(String(snapshot.payload)) as PlayerImport).players.find(p=>p.id===q.playerId);
      if(!player?.screenshot) throw new ServiceError("not_found","该版本没有选手截图");
      const ref=player.screenshot;
      const imageId=q.field==="exposure"&&ref.exposure?(ref.exposureId??ref.id):q.field==="holdings"&&ref.holdings?(ref.holdingsId??ref.id):!q.field?ref.id:null;
      if(!imageId) throw new ServiceError("not_found","该字段没有对应截图");
      const blob=db.prepare("SELECT mime,image FROM screenshot_blobs WHERE id=?").get(imageId);
      if(!blob) throw new ServiceError("not_found","未找到此版本的截图");
      return {image:"data:"+blob.mime+";base64,"+Buffer.from(blob.image as Uint8Array).toString("base64")};
    }
    const followed = db.prepare("SELECT playerId FROM follows WHERE matchId=? AND divisionId=? ORDER BY playerId").all(q.matchId,q.divisionId).map(r=>String(r.playerId));
    if (q.rankBasis && !["today","previous","yesterday"].includes(q.rankBasis)) invalid("分组依据无效");
    const options:PlayerOptions = {date,rankBasis:q.rankBasis==="today"?"today":"previous",n:bounded(q.groupSize,20,10000),
      ...(q.groupPct ? {pct:bounded(q.groupPct,10,50)/100} : {}), followed,watch:[...watch]};
    const common = {date,revision:version.revision,importedAt:version.importedAt,asOf};
    const officialMatchSeq=bound?.matches.find(m=>m.matchId===q.matchId)?.spmatchSeq;
    const context = {...common,officialMatchSeq,matches,membership:publicBinding(bound),versions,followed};
    const cacheKey = JSON.stringify([ctx.dataRoot,bound?.generation,q.matchId,q.divisionId,lastPublished,asOf,version.revision,options]);
    if (!q.mode && recentAnalysis?.key===cacheKey) {
      return {...context,analysis:JSON.parse(recentAnalysis.json) as ReturnType<typeof analyzePlayers>};
    }
    // 每个交易日取截至 asOf 的最新版本；所选日期固定用所选版本
    const pinned=`SELECT tradeDate,MAX(revision) AS revision FROM snapshots WHERE matchId=? AND divisionId=? AND tradeDate<=?
      AND importedAt<=? AND (tradeDate<>? OR revision=?) GROUP BY tradeDate`;
    const pin=[q.matchId,q.divisionId,date,asOf,date,version.revision];
    if (q.mode==="history" && q.playerId) {
      // 选手时间轴要整场，但只取这一人的一行：在 SQLite 里拆 JSON，不在 JS 里解析整场快照
      const rows=db.prepare(`SELECT s.tradeDate AS date, s.revision AS revision,
        json_extract(s.payload,'$.previousTradeDate') AS previousDate,
        (SELECT p.value FROM json_each(s.payload,'$.players') p WHERE json_extract(p.value,'$.id')=? LIMIT 1) AS row
        FROM snapshots s JOIN (${pinned}) v ON s.tradeDate=v.tradeDate AND s.revision=v.revision
        WHERE s.matchId=? AND s.divisionId=? ORDER BY s.tradeDate`)
        .all(q.playerId,...pin,q.matchId,q.divisionId);
      // 缺席的日期保留断点，不能沿用前一日的名单和收益。
      return {...common,history:rows.map(r=>({
        ...(r.row ? JSON.parse(String(r.row)) as PlayerImport["players"][number] : {
          id:q.playerId,name:"",rank:null,state:"unknown",dayReturn:null,totalReturn:null,
          exposure:null,holdingsState:"unknown",symbols:[]
        }),
        date:String(r.date),revision:Number(r.revision),previousDate:r.previousDate==null?null:String(r.previousDate),
      }))};
    }
    // 统计只用到近 20 日窗口、前一日迁移和连续领先（超出窗口按下限标注），一整年的比赛也只解析最近 61 个交易日
    // 点开股票详情、同期对比都要同一批快照：解析结果按版本缓存一份（快照只读，不会被统计函数改写）
    const historyKey=JSON.stringify([ctx.dataRoot,q.matchId,q.divisionId,date,lastPublished,asOf,version.revision]);
    let history:PlayerImport[];
    if (recentHistory?.key===historyKey) history=recentHistory.days;
    else {
      history=[];
      const snapshots=db.prepare(`SELECT s.payload FROM snapshots s JOIN (
        SELECT * FROM (${pinned}) ORDER BY tradeDate DESC LIMIT ${historyDays}
      ) v ON s.tradeDate=v.tradeDate AND s.revision=v.revision
      WHERE s.matchId=? AND s.divisionId=? ORDER BY s.tradeDate`);
      for (const row of snapshots.iterate(...pin,q.matchId,q.divisionId)) {
        history.push(JSON.parse(String(row.payload)) as PlayerImport);
      }
      recentHistory={key:historyKey,days:history};
    }
    if (q.mode==="compare") {
      let ids:unknown;
      try { ids=JSON.parse(q.playerIds??""); } catch { invalid("请选择两至三名选手"); }
      if (!Array.isArray(ids) || ids.length<2 || ids.length>3 || new Set(ids).size!==ids.length ||
        !ids.every(id=>typeof id==="string" && history.some(day=>day.players.some(p=>p.id===id)))) invalid("请选择本赛组内两至三名不同选手");
      return {...common,comparison:comparePlayers(history,options,ids)};
    }
    if (q.mode==="history") {
      if (q.symbol) return {...common,history:stockHistory(history,options,q.symbol)};
      invalid("请选择股票或选手");
    }
    const analysis=analyzePlayers(history,options);
    if (!q.mode) {
      const json=JSON.stringify(analysis);
      recentAnalysis=Buffer.byteLength(json)<=limitBytes ? {key:cacheKey,json} : undefined;
    }
    return {...context,analysis};
  });
}

async function prepare(ctx:ServiceContext, value:unknown, expectedUserId:unknown, automated=false) {
  const inputMatch=(value && typeof value==="object" && "matchId" in value) ? value.matchId : null;
  const member=withStore(ctx,false,db=>authorize(membershipOf(db),inputMatch,expectedUserId));
  if (value && typeof value==="object" && ("sourceUserId" in value || "sourceMatchSeq" in value)) {
    const match=member.matches.find(m=>m.matchId===inputMatch);
    if (!("sourceUserId" in value) || value.sourceUserId!==member.userId || !("sourceMatchSeq" in value) ||
      !match?.spmatchSeq || value.sourceMatchSeq!==match.spmatchSeq) invalid("官网快照的登录账号或战绩赛事序号与本地参赛记录不符");
  }
  const data = normalizePlayerImport(value);
  const now = Date.now();
  const previewId = randomUUID();
  const warnings:string[]=[];
  if (!data.rankComplete) warnings.push("榜单覆盖不完整，无法确认首尾组成员。");
  if (data.expected==null) warnings.push("应报人数未知。");
  if (!data.previousTradeDate) warnings.push("未声明上一赛事交易日，跨日统计仅采用可确认相邻的快照。");
  const current = withStore(ctx,false,db=>{
    if (authorize(membershipOf(db),data.matchId,expectedUserId).generation!==member.generation) invalid("参赛资格已更新，请重新预览");
    return db?.prepare("SELECT revision,digest,payload FROM snapshots WHERE matchId=? AND divisionId=? AND tradeDate=? ORDER BY revision DESC LIMIT 1").get(data.matchId,data.divisionId,data.date);
  });
  if (automated && current) {
    const prior=JSON.parse(String(current.payload)) as PlayerImport;
    const byId=new Map(data.players.map(row=>[row.id,row]));
    for (const p of prior.players) {
      const row=byId.get(p.id);
      if (!p.screenshot) continue;
      if (!row) invalid("新榜单缺少已有原图记录的选手，已保留原版本。");
      row.screenshot=p.screenshot;
      if (p.screenshot.exposure) row.exposure=p.exposure;
      if (p.screenshot.holdings) {row.symbols=p.symbols;row.holdingsState=p.holdingsState;}
    }
  }
  const payload = JSON.stringify(data);
  if (Buffer.byteLength(payload)>limitBytes) invalid("文件超过 8 MiB");
  const digest = createHash("sha256").update(payload).digest("hex");
  if (current && current.digest!==digest) {
    const prior = JSON.parse(String(current.payload)) as PlayerImport;
    const readable = (d:PlayerImport)=>d.players.filter(complete).length;
    if ((prior.rankComplete && !data.rankComplete) || prior.players.length>data.players.length || readable(prior)>readable(data)) {
      if(automated) invalid("本次榜单或可读持仓覆盖下降，已保留原版本，请核对官网。");
      warnings.push(`此次覆盖下降：名单 ${prior.players.length} → ${data.players.length} 人，完整可读持仓 ${readable(prior)} → ${readable(data)} 人，完整榜单 ${prior.rankComplete?"是":"否"} → ${data.rankComplete?"是":"否"}。确认后将默认显示新版本，旧版本仍可回看。`);
    } else warnings.push("该日已有快照，本次文件按整日版本保存；请核对覆盖范围。");
  }
  await savePreview(ctx,previewId,{data,digest,expires:Math.min(now+PREVIEW_MS,Date.parse(member.expiresAt)),generation:member.generation,baseRevision:Number(current?.revision??0),created:performance.timeOrigin+performance.now()});
  return {previewId,matchName:data.matchName,divisionName:data.divisionName,date:data.date,playerCount:data.players.length,warnings};
}

export async function publishContestDay(ctx:ServiceContext,userId:string,data:unknown) {
  const preview=await prepare(ctx,data,userId,true);
  const saved=await writePlayerAnalysis(ctx,{action:"commitImport",expectedUserId:userId,previewId:preview.previewId});
  if(!("revision" in saved)) invalid("快照未发布");
  return {playerCount:preview.playerCount,revision:saved.revision};
}

export function checkContestReport(ctx:ServiceContext,matchId:string,body:Record<string,unknown>) {
  return withStore(ctx,false,db=>{
    authorize(membershipOf(db),matchId,body.expectedUserId);
    if(typeof body.date!=="string" || !/^\d{4}-\d\d-\d\d$/.test(body.date) || typeof body.playerId!=="string" ||
       !/^\d{1,16}$/.test(body.playerId) || typeof body.divisionId!=="string" || typeof body.revision!=="number" || !Number.isSafeInteger(body.revision)) invalid("选手或报单日期无效");
    const row=db?.prepare(`SELECT 1 FROM snapshots s,json_each(s.payload,'$.players') p WHERE
      matchId=? AND divisionId=? AND tradeDate=? AND revision=? AND json_extract(p.value,'$.id')=? LIMIT 1`)
      .get(matchId,body.divisionId,body.date,body.revision,body.playerId);
    if(!row)invalid("当前版本未找到该选手的报单记录");
    return [body.playerId,body.date];
  });
}

/**
 * 写操作。「确认导入」只写入一次:同一份预览再确认(或在另一个进程同时确认)时,快照库按内容指纹认出已经写过,返回同一个版本号。
 */
export async function writePlayerAnalysis(ctx:ServiceContext,body:Record<string,unknown>) {
  if(body.action==="reviewScreenshot") return withStore(ctx,true,db=>{
    authorize(membershipOf(db),body.matchId,body.expectedUserId);
    return reviewScreenshot(db!,body);
  });
  if (body.action==="previewImport") return await prepare(ctx,body.data,body.expectedUserId);
  if (body.action==="commitImport") {
    const preview = await readPreview(ctx,String(body.previewId));
    if (!preview) invalid("导入预览已过期，请重新选择文件");
    const {data,digest} = preview;
    return withStore(ctx,true,db=>{
      const member=authorize(membershipOf(db),data.matchId,body.expectedUserId);
      if (preview.generation!==member.generation) invalid("参赛资格已更新，请重新预览文件");
      const keys = [data.matchId,data.divisionId,data.date];
      const old = db!.prepare("SELECT revision FROM snapshots WHERE matchId=? AND divisionId=? AND tradeDate=? AND digest=?").get(...keys,digest);
      let revision = Number(old?.revision??0);
      if (!old) {
        const head = Number(db!.prepare("SELECT COALESCE(MAX(revision),0) AS rev FROM snapshots WHERE matchId=? AND divisionId=? AND tradeDate=?").get(...keys)?.rev);
        if (head!==preview.baseRevision) invalid("该交易日已发布新版本，请重新预览并核对覆盖范围");
        revision = head+1;
        const last = db!.prepare("SELECT MAX(importedAt) AS t FROM snapshots").get()?.t;
        const importedAt = new Date(Math.max(Date.now(),last?Date.parse(String(last))+1:0)).toISOString();
        db!.prepare("INSERT INTO snapshots VALUES(?,?,?,?,?,?,?,?,?)").run(data.matchId,data.matchName,data.divisionId,data.divisionName,data.date,revision,importedAt,digest,JSON.stringify(data));
      }
      return {matchId:data.matchId,divisionId:data.divisionId,date:data.date,revision};
    });
  }
  if (body.action==="setFollow") {
    const {matchId,divisionId,playerId,followed} = body;
    if (typeof matchId!=="string" || typeof divisionId!=="string" || typeof playerId!=="string" || typeof followed!=="boolean") invalid("关注参数无效");
    return withStore(ctx,true,db=>{
      authorize(membershipOf(db),matchId,body.expectedUserId);
      if (followed) {
        const exists = db!.prepare("SELECT 1 FROM snapshots AS s,json_each(s.payload,'$.players') AS p WHERE matchId=? AND divisionId=? AND json_extract(p.value,'$.id')=? LIMIT 1").get(matchId,divisionId,playerId);
        if (!exists) invalid("赛事中没有此选手");
        db!.prepare("INSERT OR IGNORE INTO follows VALUES(?,?,?)").run(matchId,divisionId,playerId);
      } else db!.prepare("DELETE FROM follows WHERE matchId=? AND divisionId=? AND playerId=?").run(matchId,divisionId,playerId);
      return {playerId,followed};
    });
  }
  invalid("未知的选手分析操作");
}

registerView({id:"player_analysis",label:"选手分析",maxActionBytes:limitBytes,
  run:async(ctx,q,signal)=>{
    if (q.mode==="catalog") return (await import("./player_analysis_catalog.ts")).getPlayerCatalog(signal);
    const watch=(q.matchId||q.divisionId)&&q.mode!=="screenshot" ? ((await ledgerList(ctx,"watch")).watch??[]).map(r=>String(r.symbol)) : [];
    return readPlayerAnalysis(ctx,q,watch);
  },
  act:async(ctx,body,signal)=>{
    if(body.action==="recognizeScreenshot"){
      const generation=withStore(ctx,false,db=>authorize(membershipOf(db),body.matchId,body.expectedUserId).generation);
      const result=await recognizeScreenshot(body.image,signal);
      withStore(ctx,false,db=>{if(authorize(membershipOf(db),body.matchId,body.expectedUserId).generation!==generation) invalid("参赛记录已更新，请重新选择截图");});
      return result;
    }
    if (body.action==="bindProfile") return bindPlayerProfile(ctx,body.userId,signal,(await import("./player_membership.ts")).getPlayerMembership);
    return await writePlayerAnalysis(ctx,body);
  }});

registerView({id:"player_sync",label:"选手比赛同步",
  run:async(ctx,q)=>(await import("./player_sync.ts")).syncStatus(ctx,q.attempt),
  act:async(ctx,body)=>(await import("./player_sync.ts")).syncAction(ctx,body)});

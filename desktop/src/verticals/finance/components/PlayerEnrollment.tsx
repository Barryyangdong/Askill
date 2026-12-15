import { useState } from "react";
import { backend } from "../lib/backend";
import { Button } from "./ui/Button";
import { activeMembership, contestId, profileId, type PlayerMembership } from "../lib/playerEnrollment";
import { GlassCard } from "./ui/GlassCard";
import { PlayerPublicCatalog } from "./PlayerPublicCatalog";
import { beijingText } from "../../../core/lib/beijingTime.ts";

export function PlayerEnrollment({membership,onChecking,onVerified,onMatch}:{membership:PlayerMembership|null;onChecking:(busy:boolean)=>void;onVerified:(error?:string)=>void;onMatch?:(id:string)=>void}){
  const [input,setInput]=useState(membership?.userId??"");
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const [link,setLink]=useState("");
  const active=activeMembership(membership);
  async function verify(){
    const id=profileId(membership&&!membership.canRebind?membership.userId:input);
    if(!id){setError("请输入数字用户 ID，或粘贴本人淘股吧 /blog/数字ID 主页链接。");return;}
    const requested=link.trim()?contestId(link):null;
    if(link.trim()&&!requested){setError("请粘贴淘股吧比赛详情链接，链接中应包含 tid。");return;}
    setBusy(true);onChecking(true);setError("");
    try{
      const result=await backend.playerAnalysisAction<{membership:PlayerMembership}>({action:"bindProfile",userId:id});
      if(requested&&!result.membership.matches.some(m=>m.matchId===requested))throw new Error("该账号的在赛记录中没有这场比赛，请核对报名账号和比赛链接。");
      if(requested)onMatch?.(requested);
      onVerified();
    }catch(e){onVerified(e instanceof Error?e.message:"参赛记录暂时无法核验，请稍后重试。");}
    finally{setBusy(false);onChecking(false);}
  }
  return <GlassCard className="min-w-0 space-y-4 p-5">
    <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-title font-semibold text-1">{active?"已核验的参赛记录":"核验参赛记录"}</h2>
      <a href="https://www.tgb.cn/spmatch/index/" target="_blank" rel="noreferrer" className="text-xs text-2 underline-offset-2 hover:text-1 hover:underline">淘股吧比赛报名 ↗</a></div>
    {membership&&<p className="text-xs text-muted-foreground">账号 {membership.userId} · 最近核验 {beijingText(membership.checkedAt)} · {membership.expired||Date.parse(membership.expiresAt)<=Date.now()?"已到期，请重新核验":membership.matches.length+" 场在赛记录"}</p>}
    {membership?.canRebind&&<p className="text-xs text-muted-foreground">首次导入前可更正本人主页。导入后，此本地数据区固定关联该账号。</p>}
    {active&&<><p className="text-sm">{membership.matches.map(m=>m.name).join("、")}</p><p className="text-xs text-muted-foreground">以上是所填主页的公开在赛记录。当前支持本地导入，读取官网近期持仓仍需本人登录并具有该场权限。</p></>}
    {!active&&<p className="text-xs text-muted-foreground">仅限本人已报名、仍在进行的比赛。</p>}
    <form className="grid min-w-0 grid-cols-1 gap-3" onSubmit={e=>{e.preventDefault();if(!busy)void verify();}}>
      {(!membership||membership.canRebind)&&<label className="grid min-w-0 gap-1.5 text-caption text-2">本人淘股吧主页<input className="h-11 min-w-0 rounded border border-line-strong bg-layer px-3 text-body text-1 focus:border-accent" aria-label="本人淘股吧用户 ID 或主页链接" value={input} onChange={e=>setInput(e.target.value)} placeholder="用户 ID 或主页链接"/></label>}
      <label className="grid min-w-0 gap-1.5 text-caption text-2">比赛链接 · 可选<input className="h-11 min-w-0 rounded border border-line-strong bg-layer px-3 text-body text-1 focus:border-accent" aria-label="已报名的淘股吧比赛链接" value={link} onChange={e=>setLink(e.target.value)} placeholder="已报名的比赛链接"/></label>
      <Button variant="primary" type="submit" disabled={busy||!(membership||input.trim())} className="mt-1 justify-self-start">{busy?"正在核验…":membership?"重新核验参赛记录":"核验我的比赛"}</Button>
    </form>
    {error&&<p role="alert" className="text-xs text-error">{error}</p>}
    {!active&&<PlayerPublicCatalog/>}
  </GlassCard>;
}


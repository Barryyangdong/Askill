import {listRecords} from '../ledger.ts';
import {registerView} from '../views.ts';
import type {ServiceContext} from '../service.ts';

export async function planReviewData(ctx:Pick<ServiceContext,'dataRoot'>){
 const criteria=await listRecords(ctx.dataRoot,'criterion');
 const reviews=(await listRecords(ctx.dataRoot,'plan_review')).reverse().sort((a,b)=>b.created_at.localeCompare(a.created_at));
 const latest=new Map<string,typeof reviews[number]>();
 for(const r of reviews)if(!latest.has(String(r.criterion_id)))latest.set(String(r.criterion_id),r);
 const counts:Record<string,number>={unreviewed:0,stale:0,not_triggered:0,unexecuted:0,as_planned:0,deviation:0,unknown:0};
 for(const c of criteria){const r=latest.get(c.id);const saved=(r?.snapshot as {criterion?:unknown}|undefined)?.criterion;
   const state=!r?'unreviewed':JSON.stringify(saved)!==JSON.stringify(c)?'stale':String(r.outcome);counts[state]++;
 }
 return {criteria,reviews,trades:await listRecords(ctx.dataRoot,'trade'),counts};
}
/**
 * 旧的手动执行复核只读：守规矩了吗的逐笔核对改成按模式自动对账（journal/mode_check.ts），
 * 以前写下的复核结果作为那一笔的小字显示（关联了哪几笔成交），不再新写。
 */
registerView({id:'plan_review',label:'计划执行复核',run:ctx=>planReviewData(ctx)});

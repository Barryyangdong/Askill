import { declareDocKind, userStore } from "./user_store.ts";

export const DETAIL_KIND = "guided-records";
declareDocKind(DETAIL_KIND, { dir: "guided-records" });
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const valid = (id: string) => /^[a-f0-9][a-f0-9-]{0,63}$/.test(id);

// Detach before publishing either event. The id is assigned by the worker, never a tool argument.
export async function detachRecords(root:string,id:string,raw:unknown):Promise<unknown>{
  if(!obj(raw)||!obj(raw.result)||!obj(raw.result.ui_only))return raw;
  const ui=raw.result.ui_only, records=ui.records;
  if(!obj(records))return raw;
  delete ui.records;
  try{
    if(!valid(id))throw Error();
    const counts:Record<string,number>={};
    for(const [key,list] of Object.entries(records)){
      if(!/^[a-z]{1,24}$/.test(key)||!Array.isArray(list)||!list.every(obj))throw Error();
      counts[key]=list.length;
    }
    await userStore(root).docs.put(DETAIL_KIND,id,JSON.stringify(records),{ifVersion:0});
    ui.record_counts=counts;
  }catch{ui.records_error="明细未能保存，本轮仅提供汇总。";}
  return raw;
}

export async function recordPage(root:string,id:string,q:Record<string,string|undefined>){
  if(!valid(id)||!q.group||!/^[a-z]{1,24}$/.test(q.group))return null;
  const doc=await userStore(root).docs.get(DETAIL_KIND,id);
  if(!doc)return null;
  const data=JSON.parse(doc.body);
  if(!Object.hasOwn(data,q.group)||!Array.isArray(data[q.group]))return null;
  const code=(q.code??"").slice(0,32).toUpperCase();
  const a=q.start?.slice(0,10), b=q.end?.slice(0,10);
  const list=(data[q.group] as Record<string,unknown>[]).map((row,i)=>({...row,seq:i+1}) as Record<string,unknown>)
    .filter(r=>{
      const day=String(r.date??"").slice(0,10);
      return (!code||String(r.code).toUpperCase().includes(code))&&(!a||day>=a)&&(!b||day<=b);
    });
  const page=Math.max(1,Math.min(Math.ceil(list.length/16),Math.trunc(Number(q.page)||1)));
  return {total:list.length,page,rows:list.slice(16*(page-1),16*page)};
}

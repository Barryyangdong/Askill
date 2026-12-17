import { backtestSymbol } from "./researchTools.ts";
import { readDraft, writeDraft } from "./drafts.ts";

/** Keep experiment context stable while a detached turn starts or resumes. */
export function backtestSourceKey(params:URLSearchParams):string {
 const parts = ['pattern','mode','version'].map(key=>params.get(key)??'');
 const symbol = backtestSymbol(params);
 if (symbol) parts.push(symbol);
 return JSON.stringify(parts);
}
export function backtestJobParams(params:URLSearchParams,job?:string):URLSearchParams {
 const next=new URLSearchParams(params);
 if(job)next.set('job',job);else next.delete('job');
 return next;
}

export interface PendingTurn { session: string; turn: string; text: string }

export function pendingBacktestTurn(previous: PendingTurn | null, session: string, text: string, newId: () => string): PendingTurn {
 if (previous?.session === session && previous.text === text) return previous;
 return {session, text, turn:newId()};
}

export function readPendingTurn(key:string): PendingTurn | null {
 try {
   // 旧版直接写在 sessionStorage 的这个键已经不用了，顺手清掉；现在统一由草稿保管（关页时才写进本标签页）
   try { sessionStorage.removeItem(key); } catch { /* 读不了就算了 */ }
   const row = JSON.parse(readDraft(key) || "null");
   const validId = (value:unknown) => typeof value === 'string' && /^[a-zA-Z0-9][\w.-]{0,39}$/.test(value);
   return row && validId(row.session) && validId(row.turn) && typeof row.text === 'string' && row.text.length <= 4000 ? row : null;
 } catch {return null;}
}

export function savePendingTurn(key:string, turn:PendingTurn|null) {
 writeDraft(key,turn?JSON.stringify(turn):"");
}

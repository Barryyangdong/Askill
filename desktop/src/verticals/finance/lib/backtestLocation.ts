/** Keep experiment context stable while a detached turn starts or resumes. */
export function backtestSourceKey(params:URLSearchParams):string {
 return JSON.stringify(['pattern','mode','version'].map(key=>params.get(key)??''));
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
   const row = JSON.parse(sessionStorage.getItem(key) ?? 'null');
   const validId = (value:unknown) => typeof value === 'string' && /^[a-zA-Z0-9][\w.-]{0,39}$/.test(value);
   return row && validId(row.session) && validId(row.turn) && typeof row.text === 'string' && row.text.length <= 4000 ? row : null;
 } catch {return null;}
}

export function savePendingTurn(key:string, turn:PendingTurn|null) {
 try {
   if (turn) sessionStorage.setItem(key,JSON.stringify(turn));
   else sessionStorage.removeItem(key);
 } catch { /* In-memory retries remain available when tab storage is disabled. */ }
}

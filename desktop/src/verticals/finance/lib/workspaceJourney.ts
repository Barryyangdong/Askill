import { isWorkspacePath, WORKSPACE_ALIASES } from './workspaceRoutes.ts';
import { readWorkspaceContext } from './workspaceContext.ts';
import { currentCode } from './marketSymbol.ts';

// Route-specific object protocols. Unknown fields, secrets and nested returnTo never travel.
type Validator = (value: string) => boolean;
const identity: Validator = value => /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(value);
const day: Validator = value => readWorkspaceContext(JSON.stringify({date:value})).date === value;
const symbol: Validator = value => readWorkspaceContext(JSON.stringify({symbol:value})).symbol === value;
const positive: Validator = value => /^[1-9]\d{0,8}$/.test(value);
const choice = (...values:string[]):Validator => value => values.includes(value);
const text: Validator = value => value.length > 0 && value.length <= 200 && !/[\x00-\x1f\x7f]/.test(value);
const fields: Record<string,Record<string,Validator>> = {
 '/watch':{tab:choice('live','intraday'),filter:identity},
 '/workbench':{tab:choice('chart','fundamentals','research','debate','overview')},
 '/shortline':{reminder:choice('close','premarket'),reminderDay:day},
 '/observations':{id:identity,thesis:identity,run:identity,pattern:identity,mode:identity,version:positive},
 // 我的模式：m 是选中的模式。从回测报告点进个股页再「返回」，要回到原来选中的那个。
 // view / run / mode / version / pattern / tactic / preset / lib 是 2026-12-04 以前「模式研究」一页三段时的参数：旧记录里的来源链接照样认，
 // 打开后由路由落到交易模式内相应位置（lib/modeRoutes.ts）
 '/modes/report/:runId':{m:identity,pane:choice('daily','rules'),sourceRun:value=>/^\d{8}-\d{6}-[a-f0-9]{6}$/.test(value)},
 '/modes/mode-report/:runId':{m:identity,pane:choice('daily','rules')},
 '/modes':{m:identity,fromMode:identity,new:choice('1'),rule:identity,pane:choice('daily','rules'),run:identity,mode:identity,version:positive,pattern:identity,view:choice('tactics','modes','watch','patterns','rules'),tactic:identity,preset:identity,lib:choice('mine','preset')},
 // 旧地址：tactic / preset / lib 是选中的那条；new=1 打开新建编辑器
 '/modes/tactics':{fromMode:identity,rule:identity,version:positive,tactic:identity,preset:identity,lib:choice('mine','preset'),new:choice('1')},
 // 旧「条件筛选」：地址保留，路由打开新建战法
 '/candidates':{pattern:identity,mode:identity,version:positive,rule:identity},
 '/backtest':{job:identity,mode:identity,version:positive,pattern:identity},
 '/tasks':{job:identity}, '/debate':{job:identity},
 '/settings':{section:choice('notifications','data','ai')},
 '/research':{tab:identity,run:identity}, '/my-stocks':{tab:choice('all','watch','hold'),entry:choice('1')},
 '/my-reports':{report:identity,page:positive,run:identity}, '/notes':{id:identity,q:text,filter:identity},
};
function calendarIdentity(source:URLSearchParams, target:URLSearchParams) {
 // Match CalendarTargets precedence. Invalid higher-priority identities must not fall back to another object.
 if(source.has('message')) {const value=source.get('message')!;if(identity(value))target.set('message',value);return;}
 const kind=source.get('kind')??'criterion';
 if(!['criterion','thesis','action'].includes(kind))return;
 if(source.has('object')) {
  const value=source.get('object')!,due=source.get('due');
  if(!identity(value)||(due!==null&&!day(due)))return;
  target.set('kind',kind);target.set('object',value);if(due)target.set('due',due);return;
 }
 if(source.has('criteria')) {
  const raw=source.get('criteria')!;if(raw.length>256000)return;
  try {
   const items:unknown=JSON.parse(raw);
   if(!Array.isArray(items)||!items.length||items.length>1000||!items.every(item=>item&&typeof item==='object'&&typeof item.id==='string'&&identity(item.id)&&typeof item.due==='string'&&day(item.due)))return;
   target.set('kind',kind);
   target.set('criteria',JSON.stringify(items.map(item=>({id:item.id,due:item.due}))));
  } catch { /* A malformed target never becomes a partial selection. */ }
 }
}
// Only anchors implemented by ThesisPanel/CalendarTargets; never arbitrary fragments.
function workspaceHash(path:string,hash:string):string {
 try {
  const decoded=decodeURIComponent(hash);
  const prefix=['/research','/workbench'].includes(path)?'#observation-':path==='/calendar'?'#criterion-':null;
  if(prefix&&decoded.startsWith(prefix)&&identity(decoded.slice(prefix.length)))return prefix+encodeURIComponent(decoded.slice(prefix.length));
 } catch { /* Invalid escape sequences are not a target. */ }
 return '';
}
export function workspaceReturn(raw: string | null): string | null {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return null;
  try {
    const url = new URL(raw, 'https://workspace.invalid');
    if (url.origin !== 'https://workspace.invalid' || !isWorkspacePath(url.pathname)) return null;
    const normalized=url.pathname.length>1?url.pathname.replace(/\/$/,''):url.pathname;
    const alias=WORKSPACE_ALIASES[normalized];
    url.pathname=alias?.path??normalized;
    if(alias?.tab)url.searchParams.set('tab',alias.tab);
    for(const [key,value] of Object.entries(alias?.set??{}))url.searchParams.set(key,value);
    const route='/'+url.pathname.split('/')[1];
    const query = new URLSearchParams();
    const themeFields = url.pathname === '/shortline/themes' ? {
      theme:text,themeId:text,sampleDate:day,themeView:choice('manage','review'),themeWindow:choice('10'),
    } : {};
    const report = url.pathname.match(/^\/modes\/(report|mode-report)\/[^/]+$/);
    const page = report ? "/modes/" + report[1] + "/:runId" : url.pathname;
    const allowed={symbol,date:day,...(fields[page]??fields[route]),...themeFields};
    for (const [key,valid] of Object.entries(allowed)) {
      const raw=url.searchParams.get(key),value=key==='symbol'&&raw?currentCode(raw):raw;
      if(value!==null&&valid?.(value))query.set(key,value);
    }
    if(route==='/calendar')calendarIdentity(url.searchParams,query);
    return url.pathname + (query.size ? `?${query}` : '') + workspaceHash(url.pathname,url.hash);
  } catch { return null; }
}
/** Compare route + validated business identity, ignoring ordering and navigation metadata. */
export function sameWorkspaceLocation(left: string, right: string): boolean {
 const a=workspaceReturn(left),b=workspaceReturn(right);if(!a||!b)return false;
 const canonical=(raw:string)=>{const url=new URL(raw,'https://workspace.invalid');url.searchParams.sort();return url.pathname+url.search;};
 return canonical(a)===canonical(b);
}
export interface JourneyContext {symbol?: string; date?: string; hash?: string; theme?: string; sampleDate?: string; themeId?: string}
export function journeyHref(target: string, pathname: string, search: string, overrides: JourneyContext = {}): string {
  const origin='https://workspace.invalid';
  const source = new URLSearchParams(search);
  const returnQuery = new URLSearchParams(source);
  const context = readWorkspaceContext(JSON.stringify({symbol: overrides.symbol ?? source.get('symbol'), date: overrides.date ?? source.get('date')}));
  for(const key of ['symbol','date'] as const)if(overrides[key]&&context[key])returnQuery.set(key,context[key]!);
  if(pathname==='/shortline/themes') {
    for(const key of ['theme','sampleDate','themeId'] as const)if(overrides[key])returnQuery.set(key,overrides[key]!);
  }
  const current=workspaceReturn(pathname+(returnQuery.size?`?${returnQuery}`:'')+(overrides.hash??''))??'/watch';
  // Only internal destinations are accepted. Never reinterpret an external URL as a local path.
  const safeTarget=workspaceReturn(target);
  if(!safeTarget)return current;
  const destination = new URL(safeTarget, origin);
  for (const key of ['symbol', 'date'] as const) if (context[key] && !destination.searchParams.has(key)) destination.searchParams.set(key, context[key]!);
  const currentPath=new URL(current,origin).pathname;
  if(destination.pathname===currentPath){
    const back=workspaceReturn(source.get('returnTo'));
    if(back&&!sameWorkspaceLocation(back,destination.pathname+destination.search)){
      destination.searchParams.set('source',new URL(back,origin).pathname);
      destination.searchParams.set('returnTo',back);
    }
    return destination.pathname+destination.search+destination.hash;
  }
  destination.searchParams.set('source',currentPath);
  destination.searchParams.set('returnTo',current);
  return destination.pathname + destination.search + destination.hash;
}

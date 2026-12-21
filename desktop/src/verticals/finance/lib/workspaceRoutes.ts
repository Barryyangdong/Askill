/** Component-free contract shared by the actual router and safe workspace navigation. */
export const WORKSPACE_PATHS = ["/", "/tasks", "/companion", "/distillation", "/player-analysis", "/modes", "/modes/new", "/modes/advanced", "/modes/tactics", "/modes/report", "/modes/report/:runId", "/modes/mode-report", "/modes/mode-report/:runId", "/workbench", "/observations", "/watch", "/watch/personal", "/watch/intraday", "/watch/immersive", "/watch/market", "/shortline", "/shortline/immersive", "/shortline/themes/immersive", "/shortline/stats/immersive", "/shortline/:tab", "/journal", "/journal/:tab", "/daily-review", "/intel", "/intel/:tab", "/signals", "/signals/:tab", "/sectors", "/sectors/:key", "/candidates", "/my-stocks", "/calendar", "/backtest", "/research", "/debate", "/my-reports", "/notes", "/inbox", "/s", "/s/:symbol", "/settings", "/stock-data", "/watchlist", "/portfolio"] as const;
export type WorkspacePath = (typeof WORKSPACE_PATHS)[number];
export const workspaceRoute = (path: WorkspacePath): WorkspacePath => path;
export function isWorkspacePath(path: string): boolean {
 if(!path.startsWith('/')||path.includes('\\')||/%(?:2f|5c)/i.test(path))return false;
 const parts=path.replace(/\/$/,'').split('/');
 return WORKSPACE_PATHS.some(pattern=>{
  const expected=pattern.replace(/\/$/,'').split('/');
  return parts.length===expected.length&&expected.every((part,i)=>part.startsWith(':')? /^[A-Za-z0-9_-]+$/.test(parts[i]!):part===parts[i]);
 });
}
/** `set`：别名落地时一并带上的参数。和 router.tsx 里的 Moved 同值：缺少编号的报告地址都回交易模式 */
export const WORKSPACE_ALIASES: Record<string,{path:string;tab?:string;set?:Record<string,string>}> = {
 '/':{path:'/watch'}, '/daily-review':{path:'/shortline'}, '/stock-data':{path:'/workbench'},
 '/watchlist':{path:'/my-stocks',tab:'watch'}, '/portfolio':{path:'/my-stocks',tab:'hold'},
 '/watch/market':{path:'/shortline'}, '/s':{path:'/workbench'}, '/inbox':{path:'/observations',tab:'received'},
 '/modes/report':{path:'/modes'}, '/modes/mode-report':{path:'/modes'},
};

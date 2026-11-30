import {useContext} from 'react';
import {WorkspaceContextScope} from './WorkspaceLink';
import {normalizeMarketSymbol} from '../lib/marketSymbol';
import {Link,useLocation,useSearchParams} from 'react-router-dom';
const steps=[{to:'/shortline',name:'复盘发现'},{to:'/modes',name:'定义观察'},{to:'/backtest',name:'历史实验'},{to:'/observations',name:'向前核验'}];
export function ResearchWorkflow(){
 const {pathname}=useLocation();const [params]=useSearchParams();const context=useContext(WorkspaceContextScope);const symbol=normalizeMarketSymbol(params.get('symbol'))??context.symbol;
 return <nav aria-label="研究验证流程" className="mb-4 flex flex-wrap items-center gap-1 text-caption">{steps.map((s,i)=><Link key={s.to} aria-current={pathname===s.to?'page':undefined} to={`${s.to}${symbol?`?symbol=${encodeURIComponent(symbol)}`:''}`} className={`inline-flex h-7 items-center gap-1.5 rounded px-2 ${pathname===s.to?'bg-selected font-medium text-1':'text-2 hover:bg-layer hover:text-1'}`}><span className="num text-3">{i+1}</span>{s.name}</Link>)}</nav>;
}

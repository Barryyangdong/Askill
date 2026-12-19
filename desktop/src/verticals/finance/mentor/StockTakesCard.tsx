// 个股页、个股抽屉里的「游资怎么看」：已有的看法每人一句，点开去这只票的看法页（请人来看一次一位）。
import { Link } from 'react-router-dom';
import { hasDossier } from '@/stock/Dossier';
import { mentorHallQuery } from '@/lib/query/shared';
import { useRead } from '@/lib/query/useRead';
import { tableHref, worldApi } from '@/lib/mentorWorld';
import { AppetiteMark, Avatar, tone } from './parts';
import { stockKey } from './Table';

export function StockTakesCard({ symbol, onLeave }: { symbol: string; onLeave?: () => void }) {
  const on = hasDossier(symbol);
  const hall = useRead(mentorHallQuery.queryKey, signal => worldApi.hall(signal), { staleTime: mentorHallQuery.staleTime, enabled: on });
  const read = useRead(stockKey(symbol), signal => worldApi.stock(symbol, signal), { enabled: on });
  if (!on) return null;
  const takes = (read.data?.takes ?? []).flatMap(t => { const m = hall.data?.mentors.find(x => x.id === t.mentorId); return m ? [{ t, m }] : []; }).slice(0, 4);
  // 名单或看法还没到，先不说「没人看过」
  if ((read.loading && !read.data) || (hall.loading && !hall.data)) return <div className="mx-side" aria-busy="true"/>;
  return <div className="mx-side">
    {takes.length > 0 ? <ul>{takes.map(({ t, m }) => <li key={t.id} className="mx-tone" style={tone(m.card.hue)}><Link to={tableHref(symbol) + '&open=' + m.id} onClick={onLeave}>
      <Avatar card={m.card} size={28}/><span><b>{m.name}</b><AppetiteMark value={t.appetite}/><small>{t.take.line}</small></span></Link></li>)}</ul>
      : <p>还没人看过这只票。挑一位让他按自己的打法说说。</p>}
    <footer><Link to={tableHref(symbol)} onClick={onLeave} className="mx-more">{takes.length ? '都怎么看' : '请一位看看'} →</Link><span className="mx-dim mx-small">AI 模拟 · 非本人</span></footer>
  </div>;
}

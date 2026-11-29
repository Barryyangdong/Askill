interface DigestStock {
  symbol:string;
  preference:number|null;
  all:{holders:string[];denominator:number;comparable:number;net:number|null;added:string[]};
  top:{holders:string[];denominator:number};
}
export function playerDigest(stocks:DigestStock[],watch:Set<string>,followed:Set<string>) {
  const matches = stocks.filter(s => watch.has(s.symbol));
  const digest = new Map<string,string[]>();
  function highlight(stock:DigestStock,text:string) {
    const items = digest.get(stock.symbol) ?? [];
    items.push(text);
    digest.set(stock.symbol,items);
  }
  const preferred = matches.find(s => (s.preference ?? 0) > 0);
  if (preferred) highlight(preferred, `领先组 ${preferred.top.holders.length}/${preferred.top.denominator} 人持有，全组 ${preferred.all.holders.length}/${preferred.all.denominator} 人持有`);
  const net = [...matches].sort((a,b) => (b.all.net ?? -Infinity) - (a.all.net ?? -Infinity) || a.symbol.localeCompare(b.symbol))[0];
  if (net && (net.all.net ?? 0) > 0) highlight(net,`可比 ${net.all.comparable} 人中，持有人净增 ${net.all.net} 人`);
  const fresh = matches.map(s => ({s,count:s.all.added.filter(id => followed.has(id)).length}))
    .sort((a,b) => b.count-a.count || a.s.symbol.localeCompare(b.s.symbol))[0];
  if (fresh?.count) highlight(fresh.s,`有 ${fresh.count} 位关注选手新增持有`);
  return [...digest].map(([symbol,texts]) => ({symbol,text:texts.join("；")}));
}

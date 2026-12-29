/**
 * 后端原始异常 → 一句人话的原因摘要。原文不丢，界面放进「详情」折叠里。
 * 例：「HTTPSConnectionPool(host='www.szse.cn', port=443): Max retries exceeded … ProxyError」→「连不上数据源 www.szse.cn」
 */
export function errorSummary(raw: string | null | undefined): string {
  const text = String(raw ?? "").trim();
  if (!text) return "原因不明";
  const host = /host='([^']+)'/.exec(text)?.[1] ?? /https?:\/\/([^/\s:'"]+)/.exec(text)?.[1];
  if (/ProxyError|ConnectionPool|Max retries|ECONNREFUSED|ENOTFOUND|getaddrinfo|Connection (?:refused|reset|aborted)|Failed to establish|Network is unreachable/i.test(text)) {
    return host ? `连不上数据源 ${host}` : "连不上数据源";
  }
  if (/timed? ?out|timeout|超时/i.test(text)) return host ? `数据源 ${host} 响应超时` : "数据源响应超时";
  if (/\b(?:401|403)\b|unauthori[sz]ed|forbidden/i.test(text)) return "数据源拒绝了请求";
  if (/\b(?:429)\b|rate limit|too many requests/i.test(text)) return "数据源限流，稍后再试";
  if (/\b5\d\d\b|Internal Server Error|Bad Gateway|Service Unavailable/i.test(text)) return "数据源暂时出错";
  // 去掉异常类名前缀，取第一句，最多 40 字
  const line = text.replace(/^[A-Za-z_][\w.]*(?:Error|Exception|NotAvailable|Timeout)?:\s*/, "").split(/[。\n]/)[0]!;
  const end = line.search(/[.;]\s/);
  const plain = (end < 0 ? line : line.slice(0, end + 1)).trim();
  return plain.length > 40 ? `${plain.slice(0, 40)}…` : plain || "原因不明";
}

/** 摘要和原文一样（本来就是人话）时不必再放「详情」 */
export function needsDetail(raw: string | null | undefined, summary: string): boolean {
  const text = String(raw ?? "").trim();
  return Boolean(text) && text !== summary && text.replace(/[。.]$/, "") !== summary;
}

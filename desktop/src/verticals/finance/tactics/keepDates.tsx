/** 一段话里的日期不从中间折行（浏览器会在「2026-12-」后面断开），手机窄栏里尤其常见 */
export const keepDates = (text: string) => text.split(/(\d{4}-\d{2}-\d{2})/).map((part, i) => i % 2 ? <span key={i} className="num whitespace-nowrap">{part}</span> : part);

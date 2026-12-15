/** Only public, day-scoped values may cross this boundary. Never pass account rows or raw responses. */
export type Tone = "up" | "down";
export interface Quote {
  label: string;
  text: string;
  trace?: (number | null)[];
  warn?: boolean;
  tone?: Tone;
}
export interface Stock {
  code: string;
  name: string;
}
export interface Topic {
  name: string;
  count: number;
  detail: string;
  highest?: number;
  members: Stock[];
}
export interface Row {
  eventId?: string;
  label: string;
  value: string;
  note?: string;
  tone?: Tone;
  weight?: number;
  highest?: number;
  stock?: Stock;
  topic?: string;
  members?: Stock[];
  time?: string;
}
export interface Point {
  label: string;
  y: number | null;
  extra?: string;
  tone?: Tone;
  day?: string;
  minute?: number;
}
export interface Lens {
  id?: string;
  private?: boolean;
  title: string;
  caption: string;
  rows: Row[];
  empty?: string;
  points?: Point[];
  distribution?: { up: number | null; down: number | null };
  kind?: "topics" | "bars" | "line" | "ladder";
  unit?: string;
}
export interface Market {
  day: string;
  stamp: string;
  metrics: Quote[];
  topics: Topic[];
  panels: Lens[];
  live?: boolean;
  replay?: boolean;
  status?: string;
}
export type Picked = { stock: Stock } | { topic: string } | null;
export const signed = (n?: number | null) => (n == null ? "—" : (n > 0 ? "+" : "") + n.toFixed(2) + "%");
export const ratio = (n?: number | null) => (n == null ? "—" : Number((n * 100).toFixed(1)) + "%");
export const tone = (n?: number | null): Tone | undefined => (!n ? undefined : n > 0 ? "up" : "down");
export const count = (n?: number | null) => (n == null ? "—" : String(n));
export const money = (n?: number | null) =>
  n == null ? "—" : Math.abs(n) >= 1e8 ? (n / 1e8).toFixed(2) + "亿" : (n / 1e4).toFixed(1) + "万";
export const stock = ({ code, name }: Stock): Stock => ({ code, name });
export const hm = (value?: string | null) => {
  const m = value?.match(/^(\d\d):?(\d\d)/);
  return m ? m[1] + ":" + m[2] : "—";
};
export const topicRows = (topics: Topic[]): Row[] =>
  topics.map((t) => ({
    label: t.name,
    value: count(t.count),
    weight: t.count,
    highest: t.highest,
    topic: t.name,
    note: t.detail,
    members: t.members,
  }));
export function linkTopics(topics: Topic[], picked: Picked) {
  const selected = picked && "stock" in picked ? picked.stock : null;
  const names = new Set(
    topics
      .filter((t) =>
        selected
          ? t.members.some((s) => s.code === selected.code)
          : picked && "topic" in picked && t.name === picked.topic,
      )
      .map((t) => t.name),
  );
  if (picked && "topic" in picked) names.add(picked.topic);
  const codes = new Set(
    selected ? [selected.code] : topics.filter((t) => names.has(t.name)).flatMap((t) => t.members.map((s) => s.code)),
  );
  const match = (r: Row) =>
    Boolean(
      (r.topic && names.has(r.topic)) ||
        (r.stock && codes.has(r.stock.code)) ||
        r.members?.some((s) => codes.has(s.code)),
    );
  return { names, codes, selected, match };
}
export function focusContext(m: Market, focus: number | null, picked: Picked) {
  if (!m.day || m.replay || (focus != null && m.panels[focus]?.private)) return null;
  const link = linkTopics(m.topics, picked);
  const { match, selected, names } = link;
  const object = selected ? selected.name + " " + selected.code : [...names].join("、");
  const panel = focus == null ? null : m.panels[focus];
  const title = [m.live ? "盯盘" : "复盘", m.day, panel?.title, object].filter(Boolean).join(" · ");
  const facts = m.panels.flatMap((p) => {
    if (p.private) return [];
    const rows = p.rows.filter(match);
    const lines = (rows.length ? rows : p === panel || !picked ? p.rows : []).slice(0, p === panel ? 8 : 3);
    const point = p.points?.at(-1);
    const values = lines.map((r) =>
      [
        r.label,
        r.value,
        r.note,
        r.members
          ?.filter((s) => !picked || link.codes.has(s.code))
          .slice(0, 5)
          .map((s) => s.name)
          .join("、"),
      ]
        .filter(Boolean)
        .join(" "),
    );
    if (point && point.y != null && !values.length) values.push(point.label + " " + point.y + (p.unit ?? ""));
    return values.length ? [p.title + "（" + p.caption + "）" + values.join("，")] : [];
  });
  if (!facts.length && m.metrics.every((x) => x.text === "—")) return null;
  return {
    key: ["atlas", m.live ? "watch" : "review", m.day, focus ?? "all", selected?.code ?? object].join(":"),
    title,
    context: [
      title,
      m.stamp,
      m.status,
      m.metrics.map((x) => x.label + " " + x.text).join(" · "),
      ...facts,
      "面板仅为公开样本，未列出不表示没有。题材与消息只作关联，不能确认因果。",
    ]
      .filter(Boolean)
      .join("\n")
      .slice(0, 3600),
    suggestions: [
      "结合当前读数，哪些现象互相印证？",
      "列出与当前观察对象相关的事实和缺失的证据",
      "强弱分化主要体现在哪里？",
    ],
  };
}

/** Registry is authoritative. Unknown additions stay visible and open the actual component. */
export function arrange(
  registry: readonly { id: string; title: string }[],
  order: string[],
  summaries: Record<string, Lens>,
  extra: string[],
) {
  const byId = new Map(registry.filter((p) => p.id !== "band").map((p) => [p.id, p.title]));
  for (const id of extra) byId.set(id, summaries[id]!.title);
  return [...new Set([...order, ...byId.keys()])]
    .filter((id) => byId.has(id))
    .map((id) => ({
      title: byId.get(id)!,
      caption: "",
      rows: [],
      empty: "点标题查看明细",
      ...summaries[id],
      id,
    }));
}

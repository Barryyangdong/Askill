// 校验人格档案，并把档案用到的编号对成出处写进 knowledge/mentors/sources/<人物>.json。
// 用法：node scripts/mentor_sources.mts [人物id…]（不给就全部）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { personaSchema } from "../orchestrator/src/finance/mentor_persona.ts";
import { collectRefs } from "../orchestrator/src/finance/mentor_sources.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const dir = path.join(root, "knowledge", "mentors");
const ids = process.argv.slice(2).length ? process.argv.slice(2) : fs.readdirSync(path.join(dir, "personas")).map(f => f.replace(/\.json$/, "")).sort();
let bad = 0;
for (const id of ids) {
  const parsed = personaSchema.safeParse(JSON.parse(fs.readFileSync(path.join(dir, "personas", id + ".json"), "utf8")));
  if (!parsed.success) { bad++; console.error(id, parsed.error.issues.slice(0, 8).map(i => i.path.join(".") + " " + i.message).join("；")); continue; }
  const used = collectRefs(parsed.data);
  const index = path.join(root, ".local", "mentor-raw", id, "index.json");
  if (!fs.existsSync(index)) { console.error(id, "本机没有原料索引，出处文件不动"); continue; }
  const rows = JSON.parse(fs.readFileSync(index, "utf8")) as { i: number; date?: string; title?: string; url?: string }[];
  const links: Record<string, { date: string; title: string; url: string }> = {};
  for (const r of rows) if (used.has(r.i) && r.url && /^https?:\/\//.test(r.url))
    links[String(r.i)] = { date: (r.date ?? "").slice(0, 10), title: (r.title ?? "").slice(0, 60), url: r.url };
  const missing = [...used].filter(i => !rows.some(r => r.i === i));
  if (missing.length) { bad++; console.error(id, "原料里没有这些编号：" + missing.slice(0, 20).join("、")); continue; }
  fs.mkdirSync(path.join(dir, "sources"), { recursive: true });
  fs.writeFileSync(path.join(dir, "sources", id + ".json"), JSON.stringify({ total: rows.length, links }) + "\n");
  console.log(id, "ok", "出处 " + Object.keys(links).length + "/" + used.size);
}
process.exitCode = bad ? 1 : 0;

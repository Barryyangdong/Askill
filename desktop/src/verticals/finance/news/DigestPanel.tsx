import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { SquareTerminal } from "lucide-react";
import type { DigestVersion, DigestWindow } from "../../../../../orchestrator/src/finance/contract/news.ts";
import { backend } from "@/lib/backend";
import { hasLlm } from "@/lib/llm";
import { Button } from "@/components/ui/Button";
import { Tabs } from "@/components/ui/Tabs";
import { SaveNoteButton } from "@/components/ui/SaveNoteButton";
import { beijingText } from "../../../core/lib/beijingTime.ts";
import { digestsKey, digestsQuery } from "./queries";

const WINDOWS: { key: DigestWindow; label: string }[] = [
  { key: "pre", label: "盘前" },
  { key: "session", label: "盘中" },
  { key: "all", label: "收盘到现在" },
];

/** 一版解读的正文 + 引用：每条要点后面的编号能点开看是哪条快讯 */
export function DigestView({ v }: { v: DigestVersion }) {
  const byN = new Map(v.pack.map((p) => [p.n, p]));
  return (
    <ul className="space-y-1.5">
      {v.bullets.map((b, i) => (
        <li key={i} className="text-body text-1">
          <span>{b.text}</span>
          {b.cites.map((n) => {
            const p = byN.get(n);
            return p ? (
              <a key={n} href={p.url || undefined} target="_blank" rel="noreferrer" title={`${p.time.slice(5, 16)} ${p.source}｜${p.title}`}
                className="num ml-1 text-caption text-3 underline decoration-line-strong underline-offset-2 hover:text-1">[{n}]</a>
            ) : null;
          })}
        </li>
      ))}
    </ul>
  );
}

/**
 * 消息解读：服务端拿这段时间的快讯（带编号）让你接入的模型提炼要点，每条必须引用快讯编号、
 * 数字必须原样出现在引用里、不许出现买卖推荐类说法 —— 程序核对过才收，每次存成新版本。
 */
export function DigestPanel({ day }: { day: string }) {
  const [window, setWindow] = useState<DigestWindow>("all");
  const client = useQueryClient();
  // 已存版本走统一查询层（本机生成的，只在内存里）：切走再回来直接摆出来；取不到当没有
  const versions: DigestVersion[] = useQuery(digestsQuery(day)).data ?? [];
  const [pick, setPick] = useState(0);
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);

  useEffect(() => {
    setPick(0); setErr(null);
    return () => { abort.current?.abort(); };
  }, [day]);

  const start = async () => {
    if (!hasLlm()) { setErr("need-key"); return; }
    abort.current?.abort();
    const c = new AbortController();
    abort.current = c;
    setRunning(true); setErr(null);
    try {
      const v = await backend.newsDigestStart(day, window, c.signal);
      client.setQueryData<DigestVersion[]>(digestsKey(day), (list) => [v, ...(list ?? [])]); setPick(0);
    } catch (e) {
      if (!c.signal.aborted) setErr(e instanceof Error ? e.message : "生成失败");
    } finally { if (abort.current === c) setRunning(false); }
  };

  const v = versions[pick];
  return (
    <section aria-label="消息解读" className="mb-4 rounded-lg border-l border-accent/70 bg-layer/60 px-3 py-2.5">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-body font-semibold text-1">消息解读</span>
          <Tabs variant="segment" size="sm" label="解读哪段时间" value={window} onChange={setWindow} options={WINDOWS} />
        </div>
        <div className="flex items-center gap-2">
          {versions.length > 1 && (
            <select aria-label="历史版本" value={pick} onChange={(e) => setPick(Number(e.target.value))}
              className="h-7 rounded border border-line-strong bg-selected px-1.5 text-caption text-2">
              {versions.map((x, i) => <option key={x.id} value={i}>{beijingText(x.at, "time")} · {WINDOWS.find((w) => w.key === x.window)?.label}</option>)}
            </select>
          )}
          <Button size="sm" variant="secondary" onClick={start} loading={running} disabled={running} icon={<SquareTerminal strokeWidth={1.75} />}>
            {running ? "解读中…" : versions.length ? "再解读一版" : "让 Agent 解读"}
          </Button>
        </div>
      </div>
      {err === "need-key" ? (
        <p className="text-body text-2">还没有可用模型。<Link to="/settings" className="text-1 underline decoration-line-strong underline-offset-2 hover:decoration-current">先接入 AI</Link></p>
      ) : err ? (
        <p className="text-body text-warn">{err}</p>
      ) : v ? (
        <>
          <DigestView v={v} />
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-3">
            <span>{v.window_label} · 依据 {v.pack.length} 条快讯 · {v.brain}{v.attempts > 1 ? " · 第二稿通过核对" : ""}</span>
            <SaveNoteButton kind="今日要点" title={`${v.day} 消息解读 · ${v.window_label}`}
              content={`${v.bullets.map((b) => `- ${b.text} ${b.cites.map((n) => `[${n}]`).join("")}`).join("\n")}\n\n引用：\n${v.pack.map((p) => `[${p.n}] ${p.time} ${p.source}｜${p.title}${p.url ? `｜${p.url}` : ""}`).join("\n")}`} />
          </div>
        </>
      ) : !running ? (
        <p className="text-caption text-3">每条要点都标出依据的快讯编号，数字要能在引用里找到，不写买卖建议；程序核对过才收。</p>
      ) : (
        <p className="text-caption text-3">模型在读这段时间的快讯，通常要半分钟左右…</p>
      )}
    </section>
  );
}

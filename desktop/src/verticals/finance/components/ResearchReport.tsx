import "./researchReferences.css";
import type { backend } from "../lib/backend";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { noRemoteImages } from "../../../core/ai/noRemoteImages";
import { useId, useMemo, useRef } from "react";
import type { Components } from "react-markdown";
import { appendixIds, citationPlugin } from "../lib/reportCitations";
import { ResearchGaps } from "./ResearchGaps";


export function ResearchReport({ result }: { result: Awaited<ReturnType<typeof backend.report>> }) {
  const prefix = `reference-${useId()}-${encodeURIComponent(result.run_id)}-`;
  const panel = useRef<HTMLDetailsElement>(null);
  const ids = useMemo(() => appendixIds(result.appendix ?? ""), [result.appendix]);
  const headings = useMemo(() => {
    let fence = "", fenceLength = 0;
    return (result.report ?? "").split("\n").flatMap((line, index) => {
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (marker) {
        if (!fence) { fence = marker[0]!; fenceLength = marker.length; }
        else if (marker[0] === fence && marker.length >= fenceLength && /^ {0,3}(?:`+|~+)\s*$/.test(line)) { fence = ""; fenceLength = 0; }
        return [];
      }
      if (fence) return [];
      const heading = /^ {0,3}(#{2,3})\s+(.+?)\s*#*\s*$/.exec(line);
      return heading ? [{ line: index + 1, level: heading[1]!.length, title: heading[2]! }] : [];
    });
  }, [result.report]);
  const headingIds = new Map(headings.map(h => [h.line, `${prefix}heading-${h.line}`]));
  // Local to this synchronous Markdown render. Nothing is shared across reports/runs.
  const chapters = new Map<number, Set<string>>();
  const origin = useRef<HTMLElement | null>(null);
  const locate = (href: string, source: HTMLElement) => {
    const root = panel.current;
    const target = root?.ownerDocument.getElementById(href.slice(1));
    if (!root || !target || !root.contains(target)) return false;
    if (!root.contains(source)) origin.current = source;
    root.open = true;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "nearest", inline: "nearest", behavior: "instant" });
    return true;
  };
  const sources = (line: number) => {
    const refs = Array.from(chapters.get(line) ?? []);
    if (!refs.length) return null;
    const evidence = refs.filter(id => id.startsWith("ev-")).length;
    return <details className="research-refs not-prose">
      <summary>本节引用<span>证据 {evidence}</span><i aria-hidden="true">
        <b style={{width: `${100 * evidence / refs.length}%`}} />
      </i><span>计算 {refs.length - evidence}</span></summary>
      <div>{refs.map(id => <button key={id} type="button" data-kind={id.startsWith("ev-") ? "evidence" : "calculation"}
        onClick={e => locate(`#${prefix}${id}`, e.currentTarget)}>{id}</button>)}</div>
    </details>;
  };
  const components: Components = {
    ...noRemoteImages,
    h2: ({node, children, ...props}) => <><h2 {...props} id={headingIds.get(node?.position?.start.line ?? -1)}>{children}</h2>{sources(node?.position?.start.line ?? -1)}</>,
    h3: ({node, children, ...props}) => <><h3 {...props} id={headingIds.get(node?.position?.start.line ?? -1)}>{children}</h3>{sources(node?.position?.start.line ?? -1)}</>,
    a: ({ node: _node, href, children, ...props }) => <a {...props} href={href} onClick={event => {
      if (!href?.startsWith(`#${prefix}`)) return;
      if (locate(href, event.currentTarget)) event.preventDefault();
    }}>{children}</a>,
  };
  const appendixComponents = { ...components };
  delete appendixComponents.h2;
  delete appendixComponents.h3;
  if (result.availability === "missing") return <p className="text-body text-3">这次运行尚无报告文件，请查看上方运行状态。</p>;
  if (result.availability !== "ready" || result.report === null) return <p role="status" className="text-body text-3">报告尚未通过最终校验，正文暂不可用。本地草稿保留供排查；研究结束后可从归档重新打开。</p>;
  return <>
    {result.run_status === "incomplete" && <ResearchGaps runId={result.run_id} />}
    <div className={result.appendix ? "grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(260px,.65fr)]" : "min-w-0"}>
      <article className="research-paper rounded" aria-label="已校验研究报告">
        {headings.length > 1 && <nav aria-label="报告目录" className="mb-6 border-l border-line-strong py-1 pl-3 text-caption"><strong className="font-semibold text-1">报告目录</strong><ol className="mt-2 space-y-1">{headings.map(h=><li key={h.line} className={h.level===3?"ml-4":""}><a className="text-2 hover:text-1" href={`#${headingIds.get(h.line)}`}>{h.title}</a></li>)}</ol></nav>}
        <div className="prose prose-sm dark:prose-invert max-w-none">
          <ReactMarkdown remarkPlugins={[remarkGfm, citationPlugin(ids, prefix, false, chapters)]} components={components}>{result.report}</ReactMarkdown>
        </div>
      </article>
      {result.appendix && <details ref={panel} className="research-evidence rounded">
        <summary className="cursor-pointer text-body font-semibold text-1">证据附录</summary>
        <div className="my-3 flex flex-wrap items-center justify-between gap-1 text-caption text-3">
          <span>点计算项中的编号，继续追溯输入证据</span>
          <button type="button" className="text-accent" onClick={() => {
            const target = origin.current?.isConnected ? origin.current : panel.current?.previousElementSibling;
            target?.scrollIntoView({ block: "center", inline: "nearest" });
            if (target instanceof HTMLElement) target.focus({ preventScroll: true });
          }}>返回正文 ↑</button>
        </div>
        <div className="prose prose-sm dark:prose-invert max-h-[70vh] max-w-none overflow-auto break-words">
          <ReactMarkdown remarkPlugins={[remarkGfm, citationPlugin(ids, prefix, true)]} components={appendixComponents}>{result.appendix}</ReactMarkdown>
        </div>
      </details>}
    </div>
  </>;
}

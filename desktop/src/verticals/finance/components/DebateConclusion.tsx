import { DebateReport } from "./DebateReport";

export function conclusionSections(content: string) {
  const sections: { title: string; body: string }[] = [];
  for (const line of content.split("\n")) {
    const heading = /^##\s+(.+?)\s*$/.exec(line);
    if (heading) sections.push({ title: heading[1]!, body: "" });
    else {
      if (!sections.length) sections.push({ title: "综合判断", body: "" });
      sections[sections.length - 1]!.body += line + "\n";
    }
  }
  return sections.filter(s => s.body.trim());
}

export function DebateConclusion({ content, provisional = false }: { content: string; provisional?: boolean }) {
  const sections = conclusionSections(content);
  return <section aria-label="辩论综合判断" className="space-y-3">
    {provisional && <p role="status" className="text-caption text-3">综合判断生成中 · 以下内容尚未定稿</p>}
    <div className="grid gap-2 lg:grid-cols-2">
      {sections.map((section, index) => <article key={`${index}-${section.title}`}
        className={`panel min-w-0 p-3 ${index === 0 ? "border-l border-accent/70 lg:col-span-2" : ""}`}>
        <h3 className="mb-2 text-body font-semibold text-1">{section.title}</h3>
        <DebateReport content={section.body} />
      </article>)}
    </div>
  </section>;
}

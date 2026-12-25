/**
 * 正文里带依据的数：鼠标停着看依据，点一下（手机上只能点）弹出依据原行。
 * 折叠行的标题本身要接点击，那里只留悬停（static）。
 */
import { useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Floating } from "@/components/ui/Floating";
import { zhText } from "@/lib/zhText";

/** 依据原行给人看的写法：去掉编号，「涨停家数 = 69只」写成「涨停家数：69只」 */
export const evidenceText = (line: string): string => zhText(line.replace(/\s*\[ev-[0-9a-f]+\]/g, "").replace(/\s=\s/, "：").trim()).replace(/\s+（/g, "（");

export function CitedNumber({ notes, missing, fixed = false, children }: {
  /** 依据，一条一行 */
  notes: string[];
  /** 引了资料里没有的编号：标红 */
  missing: boolean;
  fixed?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const look = cn("underline underline-offset-[3px]", missing ? "decoration-error decoration-wavy" : "decoration-line-strong decoration-dotted");
  const title = notes.join("\n");
  if (fixed) return <span title={title} className={cn("cursor-help", look)}>{children}</span>;
  return <>
    <button ref={anchor} type="button" title={title} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((x) => !x)} className={cn("inline text-left", look)}>{children}</button>
    {open && <Floating anchor={anchor} align="start" role="dialog" aria-label="依据" className="floating info-detail" onDismiss={() => setOpen(false)}>
      {notes.map((x, i) => <p key={i} className={i ? "mt-1" : undefined}>{x}</p>)}
    </Floating>}
  </>;
}

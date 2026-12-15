import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

/** 交易工具在没有记录时仍然可以直接开始。数据缺失、读取失败另行展示。 */
export function TradingEmpty({ icon: Icon, title, note, children }: {
  icon: LucideIcon;
  title: string;
  note: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="panel flex min-h-[clamp(17rem,40vh,26rem)] flex-col items-center justify-center px-5 py-10 text-center" aria-label={title}>
      <Icon className="mb-5 h-14 w-14 text-accent sm:h-16 sm:w-16" strokeWidth={1.35} aria-hidden />
      <h2 className="text-[clamp(1.125rem,1.55vw,1.5rem)] font-semibold leading-snug tracking-tight text-1">{title}</h2>
      <p className="mt-2 max-w-lg text-body leading-6 text-2">{note}</p>
      <div className="mt-6 flex flex-wrap items-center justify-center gap-3 [&_.btn]:min-h-11 sm:[&_.btn]:min-h-9">
        {children}
      </div>
    </section>
  );
}

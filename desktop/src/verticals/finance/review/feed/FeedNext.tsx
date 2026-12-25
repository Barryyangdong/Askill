/** 信息流收尾：盘面看完了接着去哪。都是页面内的去处，点了只换页，不调模型。 */
import type { ReactNode } from "react";
import { ArrowUpRight } from "lucide-react";

export interface NextStop { key: string; label: string; hint: string; icon: ReactNode; onOpen: () => void }

export function FeedNext({ stops }: { stops: NextStop[] }) {
  if (!stops.length) return null;
  return <nav className="feed-next" aria-label="接着看">
    {stops.map(stop => <button type="button" key={stop.key} className="feed-next-stop" onClick={stop.onOpen}>
      <span className="feed-next-label">{stop.icon}{stop.label}<ArrowUpRight size={13} aria-hidden="true" /></span>
      <span className="feed-next-hint">{stop.hint}</span>
    </button>)}
  </nav>;
}

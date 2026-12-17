import { lazy, Suspense, useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { Sparkles } from "lucide-react";
import type { StockTask, ToolSource } from "@/lib/researchTools";
import "./toolLauncher.css";

const Toolbox = lazy(() => import("./Toolbox"));
const SHOW = "askill-show-tools";
interface Intent { task?: StockTask; source: ToolSource }

export function openTools(task?: StockTask, source: ToolSource = "search") {
  window.dispatchEvent(new CustomEvent<Intent>(SHOW, { detail: { task, source } }));
}

export function ToolLauncher({ source = "header" }: { source?: ToolSource }) {
  return <button type="button" className="tool-launcher" aria-haspopup="dialog" data-stock-keep=""
    onClick={() => openTools(undefined, source)} title="AI 对话、多空辩论、深度研究、游资与回测">
    <Sparkles size={15} strokeWidth={1.8} aria-hidden="true" />AI 工具
  </button>;
}

export function ToolHost() {
  const [intent, show] = useState<Intent | null>(null);
  const location = useLocation();
  useEffect(() => { show(null); }, [location.key]);
  useEffect(() => {
    const handle = (event: Event) => show((event as CustomEvent<Intent>).detail);
    window.addEventListener(SHOW, handle);
    return () => window.removeEventListener(SHOW, handle);
  }, []);
  return intent && <Suspense fallback={<span className="sr-only" role="status">正在打开 AI 工具</span>}>
    <Toolbox {...intent} close={() => show(null)} />
  </Suspense>;
}

import { codeBackThen } from "@/lib/marketSymbol";

/**
 * 换代码以前的北交所成交，页面上一律写现在的代码；这里在旁边补一句当时的代码，和券商的单子对得上。
 * 没换过代码、或那天已经换了，什么都不写。
 */
export function CodeThen({ code, day }: { code: string; day: string }) {
  const was = codeBackThen(code, day);
  return was && <span className="ml-1.5 whitespace-nowrap text-micro text-3">当时代码 <span className="font-mono">{was}</span></span>;
}

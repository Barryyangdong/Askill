import { InfoTip } from "../review/blocks/InfoTip";
import { plain } from "./format";

/**
 * 「口径」：说明这个数到底怎么算的（分母是谁、算不算平盘…）。移植自 Vibe AStock。
 * 现在和别处的说明是同一个 ⓘ（InfoTip）：鼠标停一下或点开看，点外面或 Esc 关掉；原来的「? 口径」小字按钮不再单独一种样子。
 * 整段口径只在打开的浮层里（和原来一样，不常驻在页面里）。
 */
export function Caliber({ text, label = "口径说明" }: { text: string; label?: string }) {
  return <InfoTip label={label} detail={<span className="block whitespace-pre-line">{plain(text)}</span>} />;
}

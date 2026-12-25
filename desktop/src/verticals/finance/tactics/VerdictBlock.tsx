/** 回测小结：程序按这次回测的数字写的一句话和几处要留意的地方。模式回测、战法回测弹层、战法库共用 */
import type { ReactNode } from "react";
import type { Verdict } from "./runVerdict";
import "./verdict.css";

export function VerdictBlock({ verdict, children }: { verdict: Verdict; children?: ReactNode }) {
  return <div className="vd" aria-label="回测小结">
    <p><strong>{verdict.headline}</strong>{verdict.detail}</p>
    {verdict.cautions.length > 0 && <ul>{verdict.cautions.map((c) => <li key={c}>{c}</li>)}</ul>}
    <div className="vd-foot"><small>程序按这次回测的数字写成，没有经过模型</small>{children}</div>
  </div>;
}

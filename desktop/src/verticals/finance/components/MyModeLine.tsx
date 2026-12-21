import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { modeLine, type ModesHomeLite } from "@/lib/myModes";
import { modesHomeQuery } from "../modes/api";

/** 展示件：一行「我的模式」最近一份计划的结论，点进模式页；没有我的模式时是一行轻引导 */
export function MyModeLineView({ home }: { home: ModesHomeLite }) {
  const line = modeLine(home);
  if (!line.name) {
    return <p className="ms-mode-line text-caption text-3">
      <Link className="link" to={line.to}>{line.text}</Link>：每天收盘后告诉你下一个交易日出不出手、看哪几只。
    </p>;
  }
  return <p className="ms-mode-line text-caption text-2">
    <Link to={line.to} className="ms-mode-line-link">
      <span className="text-3">我的模式</span>
      <span className="font-medium text-1">{line.name}</span>
      <span>{line.text}</span>
    </Link>
    {line.more > 0 && <Link className="link ml-3 text-3" to="/modes">另有 {line.more} 个</Link>}
  </p>;
}

/** 容器：取模式首屏（只用我的模式那几项）。没取到就不画，不打扰我的票本身 */
export function MyModeLine() {
  const q = useQuery(modesHomeQuery());
  if (!q.data) return null;
  return <MyModeLineView home={q.data} />;
}

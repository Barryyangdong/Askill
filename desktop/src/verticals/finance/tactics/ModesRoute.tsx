/** /modes 的路由壳：地址是 /modes/report/:runId 时整页显示回测报告，否则是模式研究。 */
import { useOutlet } from "react-router-dom";

import { ModeStudio } from "@/pages/ModeStudio";

export function ModesRoute() {
  const report = useOutlet();
  return report ?? <ModeStudio />;
}

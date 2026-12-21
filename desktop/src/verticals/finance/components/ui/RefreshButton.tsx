/**
 * 页头的「刷新」按钮：转不转看这一类查询还有没有在取的。
 *
 * 「有没有在取」只在按钮里订阅。写在页面组件里的话，每有一个查询开始或结束，整页都跟着重画一遍：
 * 复盘页一千多个组件、十几张图，点开一只票的抽屉（抽屉自己要取几份行情）就要重画四五遍。
 */
import { useIsFetching, type QueryKey } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

import { IconButton } from "./IconButton";

export function RefreshButton({ watch, hint, onRefresh }: {
  /** 哪一类查询在取时转 */
  watch: QueryKey;
  hint?: string;
  onRefresh: () => void;
}) {
  const busy = useIsFetching({ queryKey: watch }) > 0;
  return <IconButton label="刷新" hint={hint} icon={<RefreshCw />} busy={busy} disabled={busy} onClick={onRefresh} />;
}

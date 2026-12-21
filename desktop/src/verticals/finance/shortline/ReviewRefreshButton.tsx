/** 复盘各分页页头的「刷新」：屏上（当前分页）的行情查询都带 refresh=1 重取。 */
import { useQueryClient } from "@tanstack/react-query";

import { RefreshButton } from "@/components/ui/RefreshButton";
import { refreshQueries } from "@/lib/query/cached";
import { queryKeys } from "@/lib/query/keys";

export function ReviewRefreshButton() {
  const client = useQueryClient();
  return <RefreshButton watch={queryKeys.market.all} hint="重新取当前分页"
    onRefresh={() => void refreshQueries(client, { queryKey: queryKeys.market.all })} />;
}

/**
 * 情绪历史补数的子进程(由 history_backfill.ts 拉起):一批几天,做完退出。
 * 解析通达信盘后包要把五万多行读进取数进程,放在常驻的后台进程里做,内存只涨不落;子进程退出时连同它的取数进程一起还掉。
 *
 * 用法:node history_backfill_child.ts '<ServiceContext JSON>' <YYYY-MM-DD,YYYY-MM-DD,...>
 * 退出码:0 = 这批做完了(补没补上各天自己记在状态文件里),1 = 出错。
 */
import { closeFetchPools, type ServiceContext } from "../../service.ts";
import { backfillDays } from "./history_backfill.ts";

async function main(): Promise<number> {
  const raw = JSON.parse(process.argv[2] ?? "") as Partial<ServiceContext>;
  const days = (process.argv[3] ?? "").split(",").filter(Boolean);
  if (typeof raw.repoRoot !== "string" || typeof raw.dataRoot !== "string" || typeof raw.python !== "string" || !days.length || !days.every((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))) return 1;
  const ctx: ServiceContext = {
    repoRoot: raw.repoRoot, dataRoot: raw.dataRoot, python: raw.python, node: process.execPath,
  };
  const controller = new AbortController();
  for (const s of ["SIGTERM", "SIGINT"] as const) process.once(s, () => controller.abort());
  try {
    await backfillDays(ctx, days, controller.signal);
    return 0;
  } finally {
    await closeFetchPools().catch(() => undefined);
  }
}

main().then((code) => process.exit(code), (e) => { console.error(`[history-backfill] ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });

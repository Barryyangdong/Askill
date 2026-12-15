/**
 * 个股公共读数盘后预算的子进程(由 stock_prepare.ts 拉起):读台账合出股票集合、一只接一只取数整理,
 * 放在常驻的后台进程里做,内存只涨不落;一轮一个子进程、堆上限由父进程用 --max-old-space-size 定,做完退出,内存全还。
 * 股票集合只在这个子进程的内存里,进程退出就没了。
 *
 * 用法:node stock_prepare_child.ts '<ServiceContext JSON>' <YYYY-MM-DD>
 * 退出码:0 = 这一轮做完了,2 = 没做完(进了交易时段或被叫停,做到哪算哪),1 = 出错。
 */
import "./register.ts";
import "./register_tasks.ts";
import { closeFetchPools, type ServiceContext } from "../service.ts";
import { prepareStocks } from "./stock_prepare.ts";

async function main(): Promise<number> {
  const raw = JSON.parse(process.argv[2] ?? "") as Partial<ServiceContext>;
  const day = process.argv[3] ?? "";
  if (typeof raw.repoRoot !== "string" || typeof raw.dataRoot !== "string" || typeof raw.python !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return 1;
  const ctx: ServiceContext = {
    repoRoot: raw.repoRoot, dataRoot: raw.dataRoot, python: raw.python, node: process.execPath,
  };
  const controller = new AbortController();
  for (const s of ["SIGTERM", "SIGINT"] as const) process.once(s, () => controller.abort());
  try {
    return (await prepareStocks(ctx, day, controller.signal)) ? 0 : 2;
  } finally {
    await closeFetchPools().catch(() => undefined);
  }
}

main().then((code) => process.exit(code), (e) => { console.error(`[stock-prepare] ${e instanceof Error ? e.message : String(e)}`); process.exit(1); });

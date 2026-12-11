import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setSnapshotsBackend, snapshots } from "../src/snapshots.ts";
import { snapshotsContract } from "./helpers/snapshots_contract.ts";

test("共用快照(数据目录里的文件):符合行为约定", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "snapshots-"));
  const a = snapshots(dir);
  setSnapshotsBackend(null);   // 清掉本进程的对象,下一次拿到的相当于另一个进程
  const b = snapshots(dir);
  await snapshotsContract(a, b);
});

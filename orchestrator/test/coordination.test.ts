import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { coordination } from "../src/coordination.ts";
import { coordinationContract } from "./helpers/coordination_contract.ts";

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "coordination-"));

test("占位与标记(数据目录里的占位文件):符合行为约定", async () => {
  await coordinationContract(async () => { const dir = tmp(); return [coordination(dir), coordination(dir)]; }, async () => coordination(tmp()));
});

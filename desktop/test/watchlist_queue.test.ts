import assert from "node:assert/strict";
import test from "node:test";

import { backend } from "../src/verticals/finance/lib/backend.ts";
import { addWatch, hydrateWatch, loadWatch, removeWatch, replaceWatch, watchDisplayName } from "../src/verticals/finance/lib/watchlist.ts";

/** 内存台账；每次写都慢一拍，好让第二次添加在第一次写完之前发出 */
function fakeLedger() {
  const rows: { id: string; symbol: string }[] = [];
  let n = 0;
  const tick = () => new Promise((r) => setTimeout(r, 5));
  const original = { ledger: backend.ledger, watchChange: backend.watchChange };
  backend.ledger = async () => { await tick(); return { records: { watch: rows.map(r => ({ ...r })) } } as never; };
  backend.watchChange = async (action, symbols) => {
    await tick();
    let added = 0;
    if (action !== "add") {
      for (const row of [...rows]) {
        if (symbols.includes(row.symbol) === (action === "remove")) rows.splice(rows.indexOf(row), 1);
      }
    }
    if (action !== "remove") for (const symbol of symbols) {
      if (!rows.some(row => row.symbol === symbol)) { added++; rows.push({ id: `w${++n}`, symbol }); }
    }
    return { added, records: rows.map(r => ({ ...r })) } as never;
  };
  return { rows, restore: () => Object.assign(backend, original) };
}

test("研究页连着加两只自选：两只都留在台账里（审计 C3）", async () => {
  const f = fakeLedger();
  try {
    await hydrateWatch();
    assert.deepEqual(loadWatch(), []);
    const a = addWatch("600519");
    assert.deepEqual(loadWatch(), [], "没有持久化回执时不能显示已加入");
    const b = addWatch("AAPL");
    await Promise.all([a, b]);
    assert.deepEqual(f.rows.map((r) => r.symbol).sort(), ["600519", "AAPL"].sort());
    assert.deepEqual(loadWatch().sort(), ["600519", "AAPL"].sort());
    await addWatch("600519");
    assert.equal(f.rows.length, 2, "已经有了就不重复写");
    // 第一只写完时，第二只仍在排队。
    const c = addWatch("00700");
    const d = addWatch("300750");
    await c;
    assert.ok(!loadWatch().includes("300750"), "只显示已持久化的代码");
    await d;
    // 另一页添加后，本页移除一个代码，再明确替换整表。
    f.rows.push({ id: "other-tab", symbol: "600000" });
    await removeWatch("AAPL");
    assert.ok(loadWatch().includes("600000"), "另一页增加的自选不受影响");
    await replaceWatch(["600519"]);
    assert.deepEqual(f.rows.map((r) => r.symbol), ["600519"]);
    await assert.rejects(addWatch("???"), /代码不对/);
  } finally { f.restore(); }
});

test("写入与补读失败后保留确认快照，回执丢失后可重试且只有一条", async () => {
  const f = fakeLedger();
  const ok = backend.ledger;
  try {
    await hydrateWatch();
    assert.deepEqual(loadWatch(), []);
    const change = backend.watchChange;
    backend.watchChange = async () => { throw new Error("连不上"); };
    backend.ledger = async () => { throw new Error("连不上"); };
    await assert.rejects(addWatch("600519"), /连不上/);
    assert.deepEqual(loadWatch(), [], "没写进去，不能显示成「已在自选」");
    backend.watchChange = change;
    await addWatch("600519");
    assert.deepEqual(loadWatch(), ["600519"], "成功回执带回服务端记录，无需再次全表读取");
    backend.watchChange = async (...args) => { await change(...args); throw new Error("回执丢失"); };
    await assert.rejects(addWatch("AAPL"), /回执丢失/);
    backend.watchChange = change;
    await addWatch("AAPL");
    assert.deepEqual(f.rows.map(r => r.symbol), ["600519", "AAPL"]);
  } finally { backend.ledger = ok; f.restore(); }
});

test("自选名称:行情没回来时用台账里存的名称,都没有才显示代码", async () => {
  const original = backend.ledger;
  backend.ledger = async () => ({ records: { watch: [
    { id: "w1", symbol: "600519", name: "贵州茅台" },
    { id: "w2", symbol: "00700" },
    { id: "w3", symbol: "600519", name: "重复的一条" },
  ] } }) as never;
  try {
    await hydrateWatch();
    assert.equal(watchDisplayName("600519"), "贵州茅台", "行情没回来:用台账名称");
    assert.equal(watchDisplayName("600519", "茅台(行情)"), "茅台(行情)", "行情名优先");
    assert.equal(watchDisplayName("00700"), "00700", "台账也没名称:显示代码");
    assert.equal(watchDisplayName("AAPL", ""), "AAPL", "空的行情名不算");
  } finally {
    backend.ledger = original;
  }
});

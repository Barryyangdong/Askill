/**
 * 服务器「先回旧、后台补」的标记(stale: true):页面照常摆出来,但不当新鲜内容、不进本机快照,几秒后再取(退避)。
 * 明日验证带着用户自己的条件:只缓存在内存,不进浏览器存储。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { hashKey } from "@tanstack/react-query";
import { STALE_RETRY_MS, cachedQuery, serverStale, staleRefetch } from "../src/verticals/finance/lib/query/cached.ts";
import { createQueryClient } from "../src/verticals/finance/lib/query/client.ts";
import { withRenderer } from "./helpers/render.ts";

test("服务器标了 stale:照常返回,不算新鲜(下次读重取),按 3 / 6 / 12 / 30 秒退避再取,拿到新的就停", async () => {
  const client = createQueryClient();
  const replies = [{ n: 1, stale: true }, { n: 2, stale: true }, { n: 3 }];
  let calls = 0;
  const q = cachedQuery<{ n: number; stale?: boolean }, string>({
    client, key: id => ["swr", id], id: id => id, acrossPeriods: true,
    fetch: async () => replies[calls++]!,
    ttl: () => 60_000,
  });
  const queryOf = () => client.getQueryCache().get(hashKey(q.key("x")))!;
  const first = await q.read("x");
  assert.equal(first.n, 1);
  assert.ok(serverStale(first));
  assert.equal(q.peek("x"), undefined, "已过期的那份不算新鲜");
  assert.equal(staleRefetch(queryOf()), STALE_RETRY_MS[0]);
  assert.equal((await q.read("x")).n, 2, "再读就重取");
  assert.equal(staleRefetch(queryOf()), STALE_RETRY_MS[1], "连着两次过期:退到 6 秒");
  assert.equal((await q.read("x")).n, 3);
  assert.equal(staleRefetch(queryOf()), false, "补好了:不再额外重取");
  assert.equal(q.peek("x")?.n, 3, "新的那份按 ttl 算新鲜");
  assert.equal((await q.read("x")).n, 3);
  assert.equal(calls, 3);
});

test("明日验证(含自己的条件)只在内存里:不记住、不进本机快照;全市场统计照旧记住", async () => {
  await withRenderer(async renderer => {
    const { shortlineViewQuery } = await renderer.load("/src/verticals/finance/shortline/useView.ts");
    const verify = shortlineViewQuery.options({ id: "shortline_verify", day: "2026-11-16", days: undefined });
    assert.equal(verify.initialData, undefined, "没有任何浏览器存储可读");
    const history = shortlineViewQuery.options({ id: "shortline_history", day: "2026-11-16", days: 30 });
    assert.equal(typeof history.initialData, "function", "全市场统计记住上一次");
  });
});

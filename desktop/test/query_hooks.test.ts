// 查询层（TanStack Query）的钩子：往查询客户端里放好数据再渲染，断言用户看得到的内容。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf } from "./helpers/render.ts";

test("交易日志：已缓存的主视图直接显示；慢视图等主视图有了才取；个人台账在 own 键下", async () => {
  await withRenderer(async r => {
    const { useJournal, useJournalExtra } = await r.load("/src/verticals/finance/journal/useJournal.ts");
    const { queryKeys } = await r.load("/src/verticals/finance/lib/query/keys.ts");
    const View = () => {
      const j = useJournal();
      const extra = useJournalExtra("journal_env", j.revision, true);
      return createElement("p", null, `${j.st.state}:${j.st.state === "done" ? (j.st.data as { n: number }).n : "-"};慢视图 ${extra.st.state};${j.staleWhy ?? "无提示"}`);
    };
    assert.equal(textOf(r.html(View, {})), "loading:-;慢视图 loading;无提示", "没有缓存：加载中，慢视图不先取");
    const client = r.queryClient();
    client.setQueryData(queryKeys.own.any("journal"), { n: 3 });
    client.setQueryData(queryKeys.own.any("journal-extra", "journal_env"), { groups: [] });
    assert.equal(textOf(r.html(View, {}, { client })), "done:3;慢视图 done;无提示");
    assert.deepEqual(queryKeys.own.any("journal").slice(0, 1), ["own"]);
  });
});

test("盯盘轮询：缓存里有一拍就显示，取不到时留着上一拍并写明原因", async () => {
  await withRenderer(async r => {
    const { useWatchPoll, watchPollKey, watchPollOptions } = await r.load("/src/verticals/finance/shortline/useWatchPoll.ts");
    const View = () => {
      const p = useWatchPoll();
      return createElement("p", null, `${p.data ? `阶段 ${(p.data as { phase: string }).phase}` : "还没有数据"} · ${p.error ?? "正常"}`);
    };
    assert.equal(textOf(r.html(View, {})), "还没有数据 · 正常");
    const client = r.queryClient();
    client.setQueryData(watchPollKey, { phase: "盘中", poll_ms: 3000 });
    assert.equal(textOf(r.html(View, {}, { client })), "阶段 盘中 · 正常");
    // 成功听后端；还在更新时 0.5 秒后再问；没取到走全站那一套（poll_rules.test.ts），状态码要留得住
    const next = (state: object) => watchPollOptions().refetchInterval({ queryHash: "x", state: { status: "success", error: null, dataUpdatedAt: 0, dataUpdateCount: 1, errorUpdateCount: 0, errorUpdatedAt: 0, ...state } });
    assert.equal(next({ data: { poll_ms: 5000 } }), 5000);
    assert.equal(next({ data: {} }), 3000);
    assert.equal(next({ data: { poll_ms: 5000, updating: true } }), 500);
    assert.equal(next({ data: { updating: true }, status: "error", error: { status: 502 }, errorUpdateCount: 1 }), 6000);
    assert.equal(next({ data: { updating: true }, status: "error", error: { status: 403 }, errorUpdateCount: 1 }), false);
  });
});

test("侧栏未读数：收件箱写完放进同一份查询，未读数立刻跟上", async () => {
  await withRenderer(async r => {
    const { useNotifyUnread, notifyKey } = await r.load("/src/verticals/finance/hooks/useNotifyUnread.ts");
    const View = () => createElement("span", null, `${useNotifyUnread()} 条未读`);
    assert.equal(textOf(r.html(View, {})), "0 条未读", "后端没起来时不报错");
    const client = r.queryClient();
    client.setQueryData(notifyKey, { inbox: { items: [], unread: 4, total: 9 } });
    assert.equal(textOf(r.html(View, {}, { client })), "4 条未读");
  });
});

test("复盘分页视图：同一天同一窗口的缓存直接显示，没有缓存时是加载中", async () => {
  await withRenderer(async r => {
    const { useShortlineView, shortlineViewQuery } = await r.load("/src/verticals/finance/shortline/useView.ts");
    const View = () => {
      const [st] = useShortlineView("shortline_history", "2026-11-16", 5);
      return createElement("p", null, st.state === "done" ? `共 ${(st.data as { rows: number }).rows} 行${st.stale ? `（${st.stale}）` : ""}` : st.state);
    };
    assert.equal(textOf(r.html(View, {})), "loading");
    const client = r.queryClient();
    client.setQueryData(shortlineViewQuery.options({ id: "shortline_history", day: "2026-11-16", days: 5 }).queryKey, { rows: 5 });
    assert.equal(textOf(r.html(View, {}, { client })), "共 5 行");
  });
});

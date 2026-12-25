// 请求被拒（401 / 403）以后不再定时重发：远程访问的口令过期、换了新链接时，隔几秒再问还是被拒。
// 见 lib/accessGate.ts、components/layout/LedgerBoundary.tsx；轮询那一套在 poll_rules.test.ts。
import assert from "node:assert/strict";
import test from "node:test";
import { withRenderer } from "./helpers/render.ts";

test("被拒不是连不上：认得出来；等到能用了再跑一次，只跑一次，取消了就不跑", async () => {
  await withRenderer(async (r) => {
    const gate = await r.load("/src/verticals/finance/lib/accessGate.ts");
    const { ApiError } = await r.load("/src/verticals/finance/lib/backend.ts");
    assert.equal(gate.deniedByServer(new ApiError("访问链接无效或已失效", 401, "access_required")), true);
    assert.equal(gate.deniedByServer(new ApiError("远程访问时不能改这一项", 403, "remote_forbidden")), true);
    assert.equal(gate.deniedByServer(new ApiError("连接断开", 0, "network")), false);
    assert.equal(gate.deniedByServer(new ApiError("本机服务正在重启", 502, "network")), false);
    assert.equal(gate.deniedByServer(null), false);

    let ran = 0, cancelledRan = 0;
    gate.waitForAccess(() => { ran += 1; });
    const cancel = gate.waitForAccess(() => { cancelledRan += 1; });
    cancel();
    assert.equal(ran, 0, "没等到信号之前不跑");
    gate.accessRegained();
    gate.accessRegained();
    assert.equal(ran, 1, "只跑一次");
    assert.equal(cancelledRan, 0);
  });
});

test("台账外壳：连不上隔几秒自己再读，越隔越久；被拒不定时重发，等能用了再读", async () => {
  await withRenderer(async (r) => {
    const { ledgerRetry } = await r.load("/src/verticals/finance/components/layout/LedgerBoundary.tsx");
    const { ApiError } = await r.load("/src/verticals/finance/lib/backend.ts");
    assert.equal(ledgerRetry(new ApiError("访问链接无效或已失效", 401, "access_required")), false);
    assert.equal(ledgerRetry(new ApiError("连接断开", 0, "network")), 4_000);
    assert.deepEqual([1, 2, 3, 4, 9].map((n) => ledgerRetry(new ApiError("本机服务正在重启", 502, "network"), n)), [4_000, 8_000, 16_000, 30_000, 30_000], "越隔越久");
    assert.equal(ledgerRetry(new ApiError("太快了", 429, "rate_limited", 25_000)), 25_000, "限流听本机服务的");
  });
});

test("台账查询：不重试、不定时取、回到窗口不自己取；盯盘轮询不算写台账，自己写过马上算旧", async () => {
  await withRenderer(async (r) => {
    const { ledgerQuery } = await r.load("/src/verticals/finance/lib/query/personal.ts");
    const { markPersonalStale } = await r.load("/src/verticals/finance/lib/query/client.ts");
    assert.equal(ledgerQuery.retry, false);
    assert.equal("refetchInterval" in ledgerQuery, false, "台账没有定时重取");
    assert.equal("refetchOnWindowFocus" in ledgerQuery, false, "回到窗口不自己取（查询层默认关着）");

    const client = r.queryClient() as unknown as {
      setQueryData(k: readonly unknown[], d: unknown): void;
      clear(): void;
      getQueryCache(): { find(o: { queryKey: readonly unknown[] }): { isStaleByTime(ms: number): boolean } | undefined };
    };
    client.setQueryData(ledgerQuery.queryKey, { records: {}, issues: {}, kinds: {}, labels: { fields: {}, enums: {} } });
    const q = () => client.getQueryCache().find({ queryKey: ledgerQuery.queryKey })!;
    assert.equal(q().isStaleByTime(ledgerQuery.staleTime), false);
    markPersonalStale(client, "/view/shortline_watch");
    assert.equal(q().isStaleByTime(ledgerQuery.staleTime), false, "盯盘轮询（POST /view/shortline_watch）不算写台账");
    markPersonalStale(client, "/ledger/note");
    assert.equal(q().isStaleByTime(ledgerQuery.staleTime), true, "写了台账，下一处用到时马上重取");
    client.clear();
  });
});

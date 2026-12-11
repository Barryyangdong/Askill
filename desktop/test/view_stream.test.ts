import assert from "node:assert/strict";
import test, { mock } from "node:test";

/** 假的 EventSource：记下建过的连接，测试里手动发消息 */
class FakeSource {
  static last: FakeSource | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  ready: ((e: { data: string }) => void) | null = null;
  url: string;
  constructor(url: string) { this.url = url; FakeSource.last = this; }
  addEventListener(type: string, fn: (e: { data: string }) => void) { if (type === "ready") this.ready = fn; }
  close() {}
}
(globalThis as { EventSource?: unknown }).EventSource = FakeSource;
const { subscribeView, PUSH_JITTER_MS } = await import("../src/verticals/finance/lib/viewStream.ts");

test("收到变更通知后随机等 0–400ms 再取；等的时候又来通知并成一次；推不了的不取", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const random = mock.method(Math, "random", () => 0.5);
  try {
    let hits = 0;
    const off = subscribeView("shortline_watch_board", () => { hits++; });
    await Promise.resolve();
    const es = FakeSource.last!;
    assert.match(es.url, /ids=shortline_watch_board/);
    const push = (stamp: string | null) => es.onmessage!({ data: JSON.stringify({ id: "shortline_watch_board", stamp }) });
    push("a");
    assert.equal(hits, 0, "不马上取");
    push("b");
    mock.timers.tick(PUSH_JITTER_MS / 2 - 1);
    assert.equal(hits, 0);
    mock.timers.tick(1);
    assert.equal(hits, 1, "两条通知并成一次");
    push(null);
    mock.timers.tick(PUSH_JITTER_MS);
    assert.equal(hits, 1, "推不了的不取");
    random.mock.mockImplementation(() => 0.999);
    push("c");
    mock.timers.tick(PUSH_JITTER_MS - 1);
    assert.equal(hits, 2, "最多等 400ms");
    off();
  } finally {
    random.mock.restore();
    mock.timers.reset();
  }
});

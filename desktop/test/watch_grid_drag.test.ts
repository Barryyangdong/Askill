import assert from "node:assert/strict";
import test from "node:test";
import { withRenderer, textOf } from "./helpers/render.ts";
import { BOARD_COLS } from "../src/verticals/finance/shortline/todayBoard.ts";
import { cellRect, layoutIssues, layoutRows, moveItem, resizeItem, sortItems, type GridItem } from "../src/verticals/finance/shortline/watch/grid.ts";
import { defaultItems, parseItems } from "../src/verticals/finance/shortline/watch/templates.ts";
import { dragLayout } from "../src/verticals/finance/shortline/watch/gridDrag.ts";
import { placeAt } from "../src/verticals/finance/shortline/customize/arrange.ts";
import { edgeStep } from "../src/verticals/finance/shortline/customize/pointerDrag.ts";
import { insertionAt } from "../src/verticals/finance/shortline/customize/useSortHandle.ts";

const ids = (items: GridItem[]) => sortItems(items).map(it => it.i);

test("自由网格：末块直达首位，下游保持原顺序和原高度，不会因同一批碰撞而按编号重排", () => {
  const items = defaultItems();
  const start = ids(items), last = start.at(-1)!;
  const top = moveItem(items, last, 0, 0, BOARD_COLS);
  assert.deepEqual(ids(top), [last, ...start.slice(0, -1)]);
  assert.equal(layoutRows(top), layoutRows(items));
  assert.deepEqual(parseItems(top), top);
  const dense = Array.from({ length: 80 }, (_, n) => ({ i: "卡片" + n, x: 0, y: n * 3, w: BOARD_COLS, h: 3 }));
  const tall = resizeItem(dense, dense[0]!.i, BOARD_COLS, 64, BOARD_COLS);
  assert.deepEqual(ids(tall), ids(dense));
  assert.equal(layoutRows(tall), 64 + 79 * 3);
  assert.deepEqual(layoutIssues(tall, BOARD_COLS), []);
});

test("全局排序：默认布局中每块都能移到任意名次，保存读回后保留顺序、联动和尺寸", () => {
  const items = defaultItems();
  const start = ids(items);
  const linked = items.find(it => it.panel === "alerts")!;
  linked.link = 3;
  for (let from = 0; from < items.length; from++) {
    for (let to = 0; to < items.length; to++) {
      const order = [...start];
      const [id] = order.splice(from, 1);
      order.splice(to, 0, id!);
      const placed = placeAt(items, id!, to, BOARD_COLS);
      assert.deepEqual(layoutIssues(placed, BOARD_COLS), []);
      const saved = sortItems(parseItems(placed));
      assert.deepEqual(saved.map(it => it.i), order, `${id} 移到第 ${to + 1} 位`);
      assert.equal(saved.find(it => it.i === linked.i)!.link, 3);
      const original = items.find(it => it.i === id)!;
      assert.deepEqual([saved[to]!.w, saved[to]!.h], [original.w, original.h]);
    }
  }
  assert.deepEqual(ids(items), start);
});

test("预览：从面板下半部抓起，可跨屏移到顶或底，缩放按实际位移吸附并保护最小尺寸", () => {
  const m = { cols: BOARD_COLS, colWidth: 20, rowHeight: 7, gap: 4 };
  const items = defaultItems();
  const initial = structuredClone(items);
  const last = sortItems(items).at(-1)!;
  const box = cellRect(last, m);
  const p = { x: box.left + 16, y: box.top + box.height - 12 };
  const first = dragLayout(items, last, "move", m, p, { x: 16, y: 1 });
  assert.equal(ids(first)[0], last.i);
  const restored = dragLayout(first, first.find(it => it.i === last.i)!, "move", m, { x: 16, y: box.height - 12 }, p);
  assert.deepEqual(ids(restored), ids(items));
  const stable = dragLayout(items, last, "resize", m, p, { x: p.x, y: p.y + 4 });
  assert.deepEqual(stable, items);
  const small = dragLayout(items, last, "resize", m, p, { x: 0, y: 0 }).find(it => it.i === last.i)!;
  assert.equal(small.h, last.minH);
  assert.deepEqual(items, initial);
});

test("滚动：按编辑区可见边界判断，越贴边越快，掉帧不大跳", () => {
  assert.equal(edgeStep(360, 120, 600, 16), 0);
  assert.ok(edgeStep(152, 120, 600, 16) < 0);
  assert.ok(edgeStep(121, 120, 600, 16) < edgeStep(152, 120, 600, 16));
  assert.equal(edgeStep(600, 120, 600, 16), -edgeStep(120, 120, 600, 16));
  assert.equal(edgeStep(610, 120, 600, 1600), edgeStep(600, 120, 600, 32));
  assert.equal(edgeStep(100, 120, 120, 16), 0);
});

test("清单和复盘预览：原位置不变，插入线与松手后的名次对应，同排按左右区分", () => {
  const boxes = [
    { left: 0, right: 120, top: 0, bottom: 40 },
    { left: 0, right: 58, top: 44, bottom: 84 },
    { left: 62, right: 120, top: 44, bottom: 84 },
    { left: 0, right: 120, top: 88, bottom: 128 },
  ];
  assert.deepEqual(insertionAt(boxes, 3, 15, 2), { near: 0, to: 0, side: "before" });
  assert.deepEqual(insertionAt(boxes, 0, 16, 120), { near: 3, to: 3, side: "after" });
  assert.deepEqual(insertionAt(boxes, 3, 30, 72), { near: 1, to: 2, side: "right" });
  assert.deepEqual(insertionAt(boxes, 0, 65, 55), { near: 2, to: 1, side: "left" });
  assert.deepEqual(insertionAt(boxes.slice(0, 3), 0, 3, 98), { near: 2, to: 2, side: "right" });
});

test("编辑网格按可见顺序提供键盘位置和操作提示，浏览状态隐藏编辑操作", async () => {
  await withRenderer(async r => {
    const { BoardGrid } = await r.load("/src/verticals/finance/shortline/watch/BoardGrid.tsx");
    const props = {
      items: [{ i: "行情", x: 0, y: 2, w: 24, h: 3 }, { i: "竞价", x: 0, y: 0, w: 24, h: 2 }],
      cols: BOARD_COLS, rowHeight: 7, gap: 4, label: "面板预览",
      describe: (item: GridItem) => item.i, renderItem: (item: GridItem) => item.i,
    };
    const edit = r.html(BoardGrid, { ...props, editing: true });
    assert.equal(textOf(edit), "竞价 行情");
    assert.match(edit, /竞价，第 1 位。方向键移动，Shift 加方向键改大小，Home 置顶，End 置底/);
    assert.doesNotMatch(r.html(BoardGrid, { ...props, editing: false }), /置顶|置底|拖动改大小/);
  });
});

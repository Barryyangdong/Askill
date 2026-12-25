// 仓位一律写百分比：以前程序写的句子里是「几成」，已经存下的旧文字（旧版本的规则说明、旧报告、当时留存的计划）
// 从接口读出来时换成百分比；编辑器里填的也是百分比，存进配置时换回总资产的十分之一。
import assert from "node:assert/strict";
import test from "node:test";
import { currentWording, shareAsPercent } from "../src/verticals/finance/lib/tacticWording.ts";
import { withRenderer } from "./helpers/render.ts";

const CASES: [string, string][] = [
  ["首板：每天最多 5 只候选；每只 2 成；一直启用；不预留", "首板：每天最多 5 只候选；每只 20%；一直启用；不预留"],
  ["二板确认：每只按最多持有只数等分当天的仓位上限；全部满足才启用：涨停家数 ≥ 30 家；预留 2 成", "二板确认：每只按最多持有只数等分当天的仓位上限；全部满足才启用：涨停家数 ≥ 30 家；预留 20%"],
  ["每天收盘后从上往下判，先满足的一档生效：涨停家数 ≥ 60 家 → 8 成；否则 涨停家数 < 30 家 → 3 成；都不满足 → 6 成", "每天收盘后从上往下判，先满足的一档生效：涨停家数 ≥ 60 家 → 80%；否则 涨停家数 < 30 家 → 30%；都不满足 → 60%"],
  ["固定 6 成", "固定 60%"],
  ["最多同时持有 5 只；单票不超过 2.5 成；同题材最多 2 只", "最多同时持有 5 只；单票不超过 25%；同题材最多 2 只"],
  ["下一个交易日开盘把仓位减到 3 成以内（从浮亏最多的整只卖起），当天仓位上限不超过 3 成", "下一个交易日开盘把仓位减到 30% 以内（从浮亏最多的整只卖起），当天仓位上限不超过 30%"],
  ["按下一分钟的开盘价把仓位减到 0.5 成以内（从浮亏最多的整只卖起），当天之后的买入仓位上限不超过 0.5 成", "按下一分钟的开盘价把仓位减到 5% 以内（从浮亏最多的整只卖起），当天之后的买入仓位上限不超过 5%"],
  ["仓位上限 6 成（默认档）", "仓位上限 60%（默认档）"],
  ["仓位档位是 0 成（第 2 档条件满足）", "仓位档位是 0%（第 2 档条件满足）"],
  ["风控 2 触发（今天买成的成数 ≥ 3 成）：接下来 1 个交易日不开新仓", "风控 2 触发（今天买进的仓位 ≥ 30%）：接下来 1 个交易日不开新仓"],
  ["10 成", "100%"],
];
// 现在程序写的句子、和「成」字无关的句子：一个字都不动
const KEPT = [
  "首板：每天最多 5 只候选；每只 20%；一直启用；预留 10%",
  "仓位上限 60%（默认档）",
  "今天买成的只数 ≥ 2 只",
  "未成交 · 持股名额已满",
  "成交额 ≥ 5 亿元；换手率 ≥ 3%",
  "买入 · 开盘 · 100 股；成本 12.30 元",
  "按固定公式把当日读数折算成的分数和档位",
  "近 5 成交日内涨停 3 次",
  "",
];

test("旧文字里的「几成」换成百分比；现在的句子和别的「成」字不动", () => {
  for (const [from, to] of CASES) assert.equal(shareAsPercent(from), to, from);
  for (const text of KEPT) assert.equal(shareAsPercent(text), text, text);
  for (const [, to] of CASES) assert.equal(shareAsPercent(to), to, "换过一遍再换不变");
});

test("接口返回里只换程序写的句子：规则、开仓原因、风控说明；名称、备注这些自己起的字不碰", () => {
  const payload = {
    view: {
      modes: [{
        id: "m1", name: "半仓 5 成（激进）", note: "我一般只上 3 成",
        versions: [{ version: 1, spec: { name: "半仓 5 成（激进）", default_tier: 5, max_per_stock: 2 },
          rules: [{ section: "仓位档位", text: "固定 5 成" }, { section: "名额", text: "最多同时持有 5 只；单票不超过 2 成；不限同题材只数" }],
          rules_text: ["【仓位档位】固定 5 成", "【名额】最多同时持有 5 只；单票不超过 2 成；不限同题材只数"] }],
      }],
    },
    sim: { plan: { open: true, open_reason: "仓位上限 5 成（默认档）", cap_tenths: 5, position_tenths_now: 1.75,
      risk_triggered: [{ rule: 0, action: "reduce_to", value: 3, text: "风控 1 触发（账户当日盈亏 ≤ -2%）：下一个交易日开盘把仓位减到 3 成以内（从浮亏最多的整只卖起），当天仓位上限不超过 3 成", sell: [] }] } },
    original: { plan: { open: false, open_reason: "仓位档位是 0 成（默认档）" } },
    left: { reason: "仓位上限 6 成", screening: ["首板 · 启用条件不满足"] },
    count: 3, nothing: null,
  };
  const same = currentWording(payload);
  assert.equal(same, payload, "就地改，返回同一个对象");
  const mode = payload.view.modes[0]!;
  assert.deepEqual([mode.name, mode.note, mode.versions[0]!.spec.name], ["半仓 5 成（激进）", "我一般只上 3 成", "半仓 5 成（激进）"]);
  assert.deepEqual(mode.versions[0]!.rules.map((r) => r.text), ["固定 50%", "最多同时持有 5 只；单票不超过 20%；不限同题材只数"]);
  assert.deepEqual(mode.versions[0]!.rules_text, ["【仓位档位】固定 50%", "【名额】最多同时持有 5 只；单票不超过 20%；不限同题材只数"]);
  assert.equal(payload.sim.plan.open_reason, "仓位上限 50%（默认档）");
  assert.match(payload.sim.plan.risk_triggered[0]!.text, /把仓位减到 30% 以内（从浮亏最多的整只卖起），当天仓位上限不超过 30%$/);
  assert.equal(payload.original.plan.open_reason, "仓位档位是 0%（默认档）");
  assert.equal(payload.left.reason, "仓位上限 60%");
  // 数字字段原样：配置和计划里的仓位仍以总资产的十分之一为单位
  assert.deepEqual([mode.versions[0]!.spec.default_tier, payload.sim.plan.cap_tenths, payload.sim.plan.position_tenths_now, payload.sim.plan.risk_triggered[0]!.value], [5, 5, 1.75, 3]);
  assert.doesNotMatch(JSON.stringify({ ...payload, view: { modes: [{ ...mode, name: "", note: "", versions: [{ ...mode.versions[0], spec: {} }] }] } }), /\d ?成(?!交|本)/);
  // 不是对象的返回原样
  assert.equal(currentWording(null), null);
  assert.equal(currentWording("固定 5 成"), "固定 5 成");
});

test("仓位输入框填百分比，存进配置的是总资产的十分之一；填到一半、填错的原样留给服务端校验", async () => {
  await withRenderer(async (r) => {
    const { percentTextToShare, shareToPercentText, percentage } = await r.load("/src/verticals/finance/tactics/allocation.ts");
    for (const [share, percent] of [["2", "20"], ["0", "0"], ["10", "100"], ["2.5", "25"], ["0.5", "5"], ["0.3", "3"], ["6.1", "61"], ["1.25", "12.5"]] as const) {
      assert.equal(shareToPercentText(share), percent, `${share} → ${percent}%`);
      assert.equal(percentTextToShare(percent), share, `${percent}% → ${share}`);
    }
    // 33.3% 这类除不尽的也能原样来回
    assert.equal(shareToPercentText(percentTextToShare("33.3")), "33.3");
    assert.equal(shareToPercentText(percentTextToShare("12.34")), "12.34");
    for (const raw of ["", "abc", "20%", " "]) {
      assert.equal(percentTextToShare(raw), raw, "不是数字的原样交给服务端，由它写明哪里不对");
      assert.equal(shareToPercentText(raw), raw);
    }
    assert.deepEqual([percentage(2), percentage(0.5), percentage(6.1), percentage(10), percentage(NaN)], ["20%", "5%", "61%", "100%", "—"]);

    const { ShareInput } = await r.load("/src/verticals/finance/tactics/ModeEditor.tsx");
    const html = r.html(ShareInput, { value: "2.5", label: "默认仓位（%）", onChange: () => {} });
    assert.match(html, /aria-label="默认仓位（%）"/);
    assert.match(html, /value="25"/, "配置里的 2.5 在框里是 25");
    assert.match(html, />%</, "单位写在框后面");
    assert.match(r.html(ShareInput, { value: "abc", label: "x", onChange: () => {} }), /value="abc"/, "填错的原样显示");
  });
});

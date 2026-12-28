// 房间里的「看盘」：他当天开口第一句、整段话、周期走到哪、盯的票、接下来三种走法、手上的打法对上几张。
import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { withRenderer, textOf, type Renderer } from "./helpers/render.ts";
import { journalEntry, persona, reading, room } from "./helpers/mentorWorld.ts";

const M = "/src/verticals/finance/mentor/TodayDesk.tsx";
async function mount(r: Renderer, name: string) {
  const ui = await r.load(M);
  const { MemoryRouter } = await r.load("react-router-dom");
  const html = (props: Record<string, unknown>) => r.html(() => createElement(MemoryRouter, {}, createElement(ui[name], props)), {});
  return { html, text: (props: Record<string, unknown>) => textOf(html(props)) };
}

test("整段话按两三句一拍断开，一拍不超过 64 个字；常用打法标题只取前半截；默认展开第一条用得上的打法", async () => {
  await withRenderer(async r => {
    const { beats } = await r.load(M);
    assert.deepEqual(beats("先说结论。今天涨停 80 家。最高 6 板还在。"), ["先说结论。今天涨停 80 家。最高 6 板还在。"]);
    const long = "一".repeat(40) + "。" + "二".repeat(30) + "。三。";
    assert.deepEqual(beats(long), ["一".repeat(40) + "。", "二".repeat(30) + "。三。"]);
    assert.deepEqual(beats("没有句号"), ["没有句号"]);
    const lib = await r.load("/src/verticals/finance/lib/mentorJournal.ts");
    assert.equal(lib.shortModeTitle("暴跌日抢反弹（早期打法，后期基本放弃）"), "暴跌日抢反弹");
    assert.equal(lib.shortModeTitle("三个高确定性买点：烂板次日走强"), "三个高确定性买点");
    assert.equal(lib.shortModeTitle("A（备注）"), "A（备注）", "前半截不到两个字就用全名");
    assert.deepEqual(lib.defaultMode([{ id: 1, fit: "不适用" }, { id: 2, fit: "差一步" }, { id: 3, fit: "条件齐" }]), { id: 2, fit: "差一步" });
    assert.deepEqual(lib.defaultMode([{ id: 1, fit: "不适用" }]), { id: 1, fit: "不适用" });
    assert.deepEqual(lib.leadSentence("第一句。后面的话。"), ["第一句。", "后面的话。"]);
    assert.deepEqual(lib.leadSentence("只有一句。"), ["只有一句。", ""]);
    const hall = await r.load("/src/verticals/finance/lib/mentorHall.ts");
    assert.deepEqual(hall.proseParts("中电鑫龙 3 板，鑫龙不是", ["鑫龙", "中电鑫龙"]).filter((p: { kind: string }) => p.kind !== "text"),
      [{ kind: "stock", text: "中电鑫龙" }, { kind: "num", text: "3" }, { kind: "stock", text: "鑫龙" }], "长名字先配");
  });
});

test("看盘结果：开口一句、一行要点（态度、在等什么、盯着哪几只）、整段话、昨天说的；周期走到哪并写这时候他怎么做；打法对上几张、差什么；用不上的折成一行；防守的打法标出来", async () => {
  await withRenderer(async r => {
    const { html, text } = await mount(r, "TodayView");
    const props = { room: room(), entry: journalEntry() };
    const view = text(props), markup = html(props);
    assert.match(view, /^今天这盘，高标还在。 今天这盘，高标还在。 对不上 最近的 龙头接力还差 2 样 盯着 样本甲 样本乙 先说结论。今天涨停 80 家。最高 6 板还在。 昨天说的 昨天说等分歧，今天等到了。/, "最有用的几样提到最上面，不用翻到首屏以下；标了差一步、实际差两样的照实写");
    const one = text({ ...props, entry: journalEntry({ reading: reading({ modes: [{ modeId: "m1", fit: "差一步", have: ["有 6 板高标。"], lack: ["明天要换手，"] }] }) }) });
    assert.match(one, /^今天这盘，高标还在。 今天这盘，高标还在。 还差一步 在等 明天要换手 盯着 样本甲 样本乙/, "真的只差一样才写还差一步，并说在等什么");
    assert.match(one, /龙头接力 差一步 差：明天要换手。/);
    assert.match(markup, /<li>冰点<\/li><li aria-current="step">主升<\/li>/);
    assert.match(view, /这时候他的做法 只做最高标。 仓位：可以重仓 涨停 80 家，最高 6 板。/);
    assert.match(view, /龙头接力 差 2 样 差：明天要换手；主线要扩散。 今天用不上 1 张 冰点低吸/, "打法用短名，差的几条接成一句；用不上的不一张张列");
    assert.match(markup, /<li data-fit="差几样"><b>龙头接力<\/b><span>差 2 样<\/span>/);
    assert.match(markup, /<li data-fit="不适用"><b>今天用不上<\/b><span>1 张<\/span><p>冰点低吸<\/p><\/li>/);
    const ready = text({ ...props, entry: journalEntry({ reading: reading({ modes: [{ modeId: "m1", fit: "条件齐", have: ["主线明确，", "有换手"], lack: [] }] }) }) });
    assert.match(ready, /龙头接力 条件齐 主线明确；有换手。/, "条件齐时写齐了哪些");
    const readyMore = text({ ...props, entry: journalEntry({ reading: reading({ modes: [{ modeId: "m1", fit: "条件齐", have: ["主线明确"], lack: ["明天看承接"] }, { modeId: "m2", fit: "条件齐", have: [], lack: ["明天看承接"] }] }) }) });
    assert.match(readyMore, /龙头接力 条件齐 主线明确。 冰点低吸 条件齐 还要看：明天看承接。/, "条件齐的卡上不写「差」：有已满足的就写已满足的，只有明天要看的就叫「还要看」");
    assert.doesNotMatch(readyMore, /条件齐 差：/);
    const hit = text({ ...props, entry: journalEntry({ reading: reading({ reviewHit: "worse" }) }) });
    assert.match(hit, /昨天说的 走的是「比预期弱」那套 昨天说等分歧，今天等到了。/, "他交代了走的是哪一套就标在「昨天说的」后面");
    assert.match(text({ ...props, entry: journalEntry({ reading: reading({ reviewHit: "none" }) }) }), /昨天说的 三套预案都没对上 昨天说等分歧/);
    assert.doesNotMatch(view, /那套 昨天说等分歧|都没对上/, "早先的手记没有这一项就不标");
    assert.match(ready, /^今天这盘，高标还在。 今天这盘，高标还在。 打法对上了 对上 龙头接力 盯着/);
    assert.doesNotMatch(ready, /今天用不上/);
    // 只有防守的打法（这里把冰点低吸当成空仓等待那一类）条件齐：态度是「在防守」，不说成对上了
    const base = room().persona as { modes: Record<string, unknown>[] };
    const guarded = room({ persona: { ...base, modes: [base.modes[0], { ...base.modes[1], side: "defend" }] } });
    const defending = text({ room: guarded, entry: journalEntry({ reading: reading({ modes: [{ modeId: "m1", fit: "不适用", have: [], lack: [] }, { modeId: "m2", fit: "条件齐", have: ["连续冰点"], lack: [] }] }) }) });
    assert.match(defending, /^今天这盘，高标还在。 今天这盘，高标还在。 在防守 盯着 样本甲 样本乙/);
    assert.match(defending, /冰点低吸 防守 条件齐 连续冰点。 今天用不上 1 张 龙头接力/);
    const old = text({ ...props, entry: journalEntry({ reading: reading({ line: undefined }) }) });
    assert.match(old, /^高标没倒。/, "旧版手记没有开口一句，用核心一句");
  });
});

test("盯的票：查到代码的能点开个股、能请他细看、能去看大家怎么说；查不到的只写名字；每只写要看到什么、看到就划掉", async () => {
  await withRenderer(async r => {
    const { html, text } = await mount(r, "TodayView");
    const props = { room: room(), entry: journalEntry() };
    const view = text(props), markup = html(props);
    assert.match(view, /他盯着的票 样本甲 请他细看 大家怎么看 6 板，最高标。 要看到 换手回封。 就划掉 低开 5 个点。 样本乙 跟风。 要看到 放量。 就划掉 破位。/);
    assert.match(markup, /data-stock-link="600001"/);
    assert.match(markup, /<a class="mx-more" href="\/distillation\?mentor=m-a&amp;tab=stock&amp;symbol=600001"[^>]*>请他细看<\/a>/);
    assert.match(markup, /<a title="请甲先生细看这只票" href="\/distillation\?mentor=m-a&amp;tab=stock&amp;symbol=600001"[^>]*>样本甲<\/a>/, "要点那一行里盯着的票也能点");
    assert.match(markup, /<i>样本乙<\/i>/, "没查到代码的只写名字");
    assert.match(markup, /<a class="mx-more" href="\/distillation\?stock=600001"[^>]*>大家怎么看<\/a>/);
    assert.equal((markup.match(/大家怎么看/g) ?? []).length, 1, "样本乙没查到代码，不给去处");
    assert.match(markup, /<b>样本乙<\/b>/);
    const none = text({ ...props, entry: journalEntry({ reading: reading({ watch: [] }) }) });
    assert.doesNotMatch(none, /他盯着的票/, "一只都没盯不留空栏");
  });
});

test("明天三种走法并列三块，和小标题重复的抬头去掉；不碰单独一行；没对上的数字照实写，没取到的资料收起来", async () => {
  await withRenderer(async r => {
    const { html, text } = await mount(r, "TodayView");
    const entry = journalEntry({ unverified: ["80"], gaps: ["龙虎榜还没公布"] });
    const view = text({ room: room(), entry }), markup = html({ room: room(), entry });
    assert.match(view, /明天三种走法 比预期强 高标继续封死就跟。 和预期一样 高标震荡，只看不动。 比预期弱 高标补跌，空仓。 不碰 后排跟风不碰。/);
    assert.match(text({ room: room(), entry: journalEntry({ slot: "11:30" }) }), /下午三种走法 比预期强/, "午间写的那篇往后看的是下午");
    assert.deepEqual([...markup.matchAll(/<div data-tone="(\w+)"><h3>/g)].map(m => m[1]), ["up", "flat", "down"]);
    assert.match(markup, /data-unverified=""[^>]*>80<\/span>/);
    assert.match(view, /画虚线的数字没在当天资料里对上：80。 有 1 项资料这次没取到，他是在没有它们的情况下说的 龙虎榜还没公布$/);
    assert.match(markup, /<details><summary>有 1 项资料这次没取到/);
    assert.doesNotMatch(text({ room: room(), entry: journalEntry() }), /画虚线|这次没取到/);
  });
});

test("看盘栏：没写过时说清要自己点、用接入的 AI 写，不说会自动写好；翻到没有的那天写明；有几天能翻就给选日子", async () => {
  await withRenderer(async r => {
    const { html, text } = await mount(r, "TodayDesk");
    const base = { date: "", onDate() {}, roomKey: ["kb", "mentor-room", "m-a"] };
    const blank = text({ ...base, room: room() });
    assert.match(blank, /^他还没看过盘 翻到 选一天 2026-12-16 2026-12-15 请他现在看一眼/);
    assert.match(blank, /他还没看过这个盘。点「请他现在看一眼」，用你接入的 AI 按他的档案和当天公开行情写一篇。/);
    assert.doesNotMatch(blank, /自动写好/);
    assert.match(text({ ...base, date: "2026-12-10", room: room({ dates: ["2026-12-16"] }) }), /^12-10 没有他的看盘 请他现在看一眼/);
    const written = html({ ...base, room: room({ entry: journalEntry() }) });
    assert.match(textOf(written), /^12-16 收盘看的盘 翻到 2026-12-16 2026-12-15 请他再看一遍/);
    assert.doesNotMatch(written, /<button[^>]*disabled=""[^>]*>请他再看一遍/, "写好以后能随时再看一遍");
    assert.doesNotMatch(textOf(written), /选一天/);
  });
});

test("档案里的真话真事：不是模拟，有公开出处的才给链接；按日期新的在前；都没有就不出这一块", async () => {
  await withRenderer(async r => {
    const { html, text } = await mount(r, "RealWords");
    const p = persona({
      now: [{ date: "2025-01-02", view: "早一点的动向", refs: [1] }, { date: "2025-06-01", view: "近期动向", refs: [2] }],
      voice: { traits: [], lines: [{ text: "龙头不死，行情不止。", refs: [2] }, { text: "没对上出处的一句", refs: [9] }] },
    });
    const sources = { total: 2, links: { "1": { date: "2025-01-02", url: "javascript:alert(1)" }, "2": { date: "2025-06-01", url: "https://example.com/post/2" } } };
    const view = text({ room: room({ persona: p, sources }) }), markup = html({ room: room({ persona: p, sources }) });
    assert.match(view, /档案里的真话真事 这一块不是模拟，都有公开出处 2025-06-01 近期动向 出处 2025-01-02 早一点的动向 公开语录 「龙头不死，行情不止。」 「没对上出处的一句」/);
    assert.equal((markup.match(/href="https:\/\/example\.com\/post\/2"/g) ?? []).length, 2);
    assert.doesNotMatch(markup, /javascript:/, "不是 http 的出处不给链接");
    assert.equal(html({ room: room() }), "");
  });
});

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { personaBrief, personaSchema, readMentorPersona, stripPostRefs } from "../src/finance/mentor_persona.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));

test("退学炒股的人格档案能读出来，模式卡写到了买点和卖点", () => {
  const persona = readMentorPersona(root, "tuixue")!;
  assert.equal(persona.name, "退学炒股");
  assert.ok(persona.modes.length >= 4);
  for (const mode of persona.modes) {
    for (const key of ["setup", "pick", "entry", "exit", "invalid"] as const) assert.ok(mode[key].length >= 10, `${mode.title} 的 ${key} 太短`);
    assert.ok(mode.refs.length >= 1);
  }
  assert.ok(persona.modes.some(m => m.cases.length >= 2), "至少一张模式卡带真实案例");
});

test("档案里的原帖编号都落在蒸馏所用的范围内，留出期的帖子没有混进来", () => {
  const persona = readMentorPersona(root, "tuixue")!;
  const all = JSON.stringify(persona).match(/"refs":\[[^\]]*\]/g)!.flatMap(s => JSON.parse(s.slice(7)) as number[]);
  assert.ok(all.length > 50);
  assert.ok(all.every(n => n < persona.basis.quotes));
  for (const m of persona.modes) for (const c of m.cases) assert.ok(c.date < persona.basis.holdoutFrom!, c.date + " 在留出期内");
});

test("给模型的人格正文不含公开档案那套中性免责句，也不带原帖编号", () => {
  const brief = personaBrief(readMentorPersona(root, "tuixue")!);
  assert.match(brief, /买点：/);
  assert.match(brief, /【不做】/);
  assert.doesNotMatch(brief, /待核|有待验证|二手整理|refs/);
});

test("人格正文带看票顺序和开口样例；模式引用了不存在的阶段会被拒绝", () => {
  const persona = readMentorPersona(root, "tuixue")!;
  const brief = personaBrief(persona);
  assert.match(brief, /【看一只票的顺序】/);
  assert.ok(persona.look.order.every(o => brief.includes(o.step + "：" + o.ask)));
  assert.ok(persona.voice.samples.every(s => brief.includes(s.say)));
  // 仿写样例放在最后，离输出最近
  assert.ok(brief.indexOf("开口样例") > brief.indexOf("【不做】"));
  const broken = structuredClone(persona);
  broken.modes[0].stages = ["no-such-stage"];
  assert.equal(personaSchema.safeParse(broken).success, false);
  assert.equal(readMentorPersona(root, "../etc"), undefined);
});

test("没有人格档案的人物返回空，不抛错", () => {
  assert.equal(readMentorPersona(root, "tgb-0"), undefined);
  assert.ok(!fs.existsSync(root + "knowledge/mentors/personas/tgb-0.json"));
});

test("交割单里的实际做法进了档案和人格正文，言行不一的地方有标注", () => {
  const persona = readMentorPersona(root, "tuixue")!;
  assert.ok(persona.behavior.length >= 4);
  const swap = persona.behavior.find(b => b.conflict)!;
  assert.match(swap.observed, /\d+\/\d+/);
  const brief = personaBrief(persona);
  assert.match(brief, /【交割单里的实际做法】/);
  assert.ok(brief.includes(stripPostRefs(swap.conflict!)));
  assert.doesNotMatch(brief, /〔\d+|\[\d+\]/, "原帖编号不进给模型的正文");
  const legacy = structuredClone(persona) as Record<string, unknown>;
  delete legacy.behavior;
  assert.deepEqual(personaSchema.parse(legacy).behavior, []);
});

test("做过的案例单列在人格正文最后；手记不带案例，看票、聊天带，案例之前的部分逐字相同（同一个人的几次请求共用前缀）", () => {
  const persona = readMentorPersona(root, "tuixue")!;
  const full = personaBrief(persona), lean = personaBrief(persona, { cases: false });
  const c = persona.modes.flatMap(m => m.cases)[0]!;
  assert.ok(full.includes(c.date + " " + c.stock));
  assert.ok(!lean.includes("【做过的案例】"));
  assert.ok(full.startsWith(lean + "\n\n【做过的案例】"));
  assert.ok(full.indexOf("【做过的案例】") > full.indexOf("开口样例"));
});

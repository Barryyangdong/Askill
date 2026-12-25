import test from 'node:test';
import assert from 'node:assert/strict';
import { UNVERIFIED_REFERENCE_MARK, checkReferences, dropUnknownReferences, referenceIssue, repairReferences } from '../src/evidence_reference_gate.ts';

test('unknown references and long uncited output are rejected without claiming semantic verification',()=>{
 assert.match(referenceIssue('事实[ev-invented]',['ev-real'])!,/不存在/);
 assert.match(referenceIssue('模型自行虚构的详细陈述。'.repeat(30),['ev-real'])!,/没有引用/);
 assert.equal(referenceIssue('仅能按本期资料判断。[ev-real]',['ev-real']),null);
 assert.equal(referenceIssue('资料不足',[]),null);
});

// 下面两种写错都是拿真实场次的原消息重放出来的(同一场、同一环节):
// 资料里是 ev-9982075da060,交上来的稿写成 ev-sl-9982075da060;另一稿 531 个字一个编号都没写。
const KNOWN = ['ev-9982075da060', 'ev-8131935b44bf', 'ev-sl-5a1c840f868f', 'ev-doc-700f2e0cf426'];

test('前缀写串、尾段对得上的编号直接换回真编号;写对的不动', () => {
  const r = repairReferences('量比 0.74 倍 [ev-sl-9982075da060]，换手 8% [ev-sl-8131935b44bf][ev-sl-5a1c840f868f]。公告见 ev-700f2e0cf426。', KNOWN);
  assert.equal(r.text, '量比 0.74 倍 [ev-9982075da060]，换手 8% [ev-8131935b44bf][ev-sl-5a1c840f868f]。公告见 ev-doc-700f2e0cf426。');
  assert.equal(r.repaired, 3);
  assert.equal(referenceIssue(r.text, KNOWN), null);
  assert.deepEqual(repairReferences('照抄的 [ev-9982075da060]', KNOWN), { text: '照抄的 [ev-9982075da060]', repaired: 0 });
});

test('尾段对不上、太短、或对应不止一条的,不猜', () => {
  // 尾段错了一位
  assert.equal(repairReferences('[ev-sl-9982075da061]', KNOWN).repaired, 0);
  // 尾段太短:不拿它认
  assert.equal(repairReferences('[ev-x-a1]', ['ev-a1', 'ev-b2']).repaired, 0);
  // 两条证据尾段相同:不知道该换成哪条
  const twins = ['ev-aaaa1111bbbb', 'ev-sl-aaaa1111bbbb'];
  assert.deepEqual(repairReferences('[ev-doc-aaaa1111bbbb]', twins), { text: '[ev-doc-aaaa1111bbbb]', repaired: 0 });
});

test('引用了哪些真编号、写了哪些假编号,分开数;问题说明里点出假编号', () => {
  const text = '甲 [ev-9982075da060]，乙 [ev-made-up]，丙 [ev-9982075da060]，丁 ev-other。';
  assert.deepEqual(checkReferences(text, KNOWN), { cited: ['ev-9982075da060'], unknown: ['ev-made-up', 'ev-other'] });
  const issue = referenceIssue(text, KNOWN)!;
  assert.match(issue, /不存在的证据编号/);
  assert.match(issue, /ev-made-up、ev-other/);
});

test('正文没写编号、但同一份交稿的结构化部分引用了真编号:不算没有引用', () => {
  const prose = '综合两方陈述后的判断。'.repeat(30);
  assert.match(referenceIssue(prose, KNOWN)!, /没有引用/);
  assert.equal(referenceIssue(prose, KNOWN, '{"ev":["ev-8131935b44bf"]}'), null);
  assert.match(referenceIssue(prose, KNOWN, '{"ev":["ev-nope"]}')!, /没有引用/);
});

test('去掉假编号:原处标「出处未核实」,真编号留着,连着几个只标一次', () => {
  const r = dropUnknownReferences('换手 8% [ev-sl-5a1c840f868f][ev-fake-1][ev-fake-2]，量比 0.74 倍【ev-fake-3】，另见 ev-fake-4。', KNOWN);
  assert.equal(r.dropped, 4);
  assert.equal(r.text, `换手 8% [ev-sl-5a1c840f868f]${UNVERIFIED_REFERENCE_MARK}，量比 0.74 倍${UNVERIFIED_REFERENCE_MARK}，另见 ${UNVERIFIED_REFERENCE_MARK}。`);
  assert.deepEqual(checkReferences(r.text, KNOWN), { cited: ['ev-sl-5a1c840f868f'], unknown: [] });
  assert.deepEqual(dropUnknownReferences('都对 [ev-9982075da060]', KNOWN), { text: '都对 [ev-9982075da060]', dropped: 0 });
});

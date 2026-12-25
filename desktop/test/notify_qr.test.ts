// 接微信用的二维码（components/notify/qr.ts）：对着标准里的已知值核对（格式信息、版本信息、里德-所罗门的经典算例），
// 用这里独立写的一个解码器把矩阵读回原文（各版本、八种掩模都过一遍），再核对两张固定输入的整张矩阵
// （这两张生成后用 macOS 系统自带的二维码识别器回读过，读出来就是原文）。
import assert from "node:assert/strict";
import test from "node:test";

import { textOf, withRenderer } from "./helpers/render.ts";
import { QR_MAX_VERSION, qrCapacity, qrFormatBits, qrMatrix, qrSvgPath, qrVersionBits, qrVersionFor, rsRemainder } from "../src/verticals/finance/components/notify/qr.ts";

// ---------------------------------------------------------------- 独立的解码器（不引被测模块里的任何表）

const T_EXP: number[] = [], T_LOG: number[] = new Array(256).fill(0);
for (let i = 0, x = 1; i < 255; i++) { T_EXP[i] = x; T_LOG[x] = i; x *= 2; if (x > 255) x ^= 0x11d; }
const gmul = (a: number, b: number) => (a === 0 || b === 0 ? 0 : T_EXP[(T_LOG[a]! + T_LOG[b]!) % 255]!);
/** 标准表 9：等级 M 各版本的 [每块纠错码字数, [块数, 每块数据码字数]…] */
const SPEC: [number, [number, number][]][] = [
  [10, [[1, 16]]], [16, [[1, 28]]], [26, [[1, 44]]], [18, [[2, 32]]], [24, [[2, 43]]],
  [16, [[4, 27]]], [18, [[4, 31]]], [22, [[2, 38], [2, 39]]], [22, [[3, 36], [2, 37]]], [26, [[4, 43], [1, 44]]],
];
const CENTERS: number[][] = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
/** 标准表 C.1：等级 M、掩模 0–7 的格式信息 */
const FORMAT_M = [0b101010000010010, 0b101000100100101, 0b101111001111100, 0b101101101001011, 0b100010111111001, 0b100000011001110, 0b100111110010111, 0b100101010100000];
const MASK: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0, (_x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0, (x, y) => (x * y) % 2 + (x * y) % 3 === 0,
  (x, y) => ((x * y) % 2 + (x * y) % 3) % 2 === 0, (x, y) => ((x + y) % 2 + (x * y) % 3) % 2 === 0,
];

function decode(m: boolean[][]): { text: string; version: number; mask: number } {
  const n = m.length;
  const version = (n - 17) / 4;
  assert.ok(Number.isInteger(version) && version >= 1 && version <= 10, `边长 ${n}`);
  for (const row of m) assert.equal(row.length, n);
  const bit = (x: number, y: number) => (m[y]![x] ? 1 : 0);
  // 格式信息：两份都读，必须一样，而且是标准表里等级 M 的那八个之一
  const copy1 = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  const copy2 = [...Array.from({ length: 8 }, (_, i) => [n - 1 - i, 8]), ...Array.from({ length: 7 }, (_, k) => [8, n - 7 + k])];
  const read = (cells: number[][]) => cells.reduce((v, [x, y], i) => v | (bit(x!, y!) << i), 0);
  const fmt = read(copy1);
  assert.equal(read(copy2), fmt, "两份格式信息一样");
  const mask = FORMAT_M.indexOf(fmt);
  assert.ok(mask >= 0, `格式信息 ${fmt.toString(2)} 是等级 M 的合法值`);
  assert.equal(bit(8, n - 8), 1, "固定的深色模块");
  // 功能图形占的模块
  const fn = (x: number, y: number): boolean => {
    if ((x < 9 && y < 9) || (x >= n - 8 && y < 9) || (x < 9 && y >= n - 8)) return true;
    if (x === 6 || y === 6) return true;
    if (version >= 7 && ((x >= n - 11 && x <= n - 9 && y < 6) || (y >= n - 11 && y <= n - 9 && x < 6))) return true;
    const c = CENTERS[version - 1]!, last = c.length - 1;
    for (let i = 0; i <= last; i++) for (let j = 0; j <= last; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      if (Math.abs(x - c[i]!) <= 2 && Math.abs(y - c[j]!) <= 2) return true;
    }
    return false;
  };
  // 蛇形读出码字
  const [ecLen, groups] = SPEC[version - 1]!;
  const blocks = groups.flatMap(([count, size]) => Array.from({ length: count }, () => ({ size, data: [] as number[], ec: [] as number[] })));
  const total = blocks.reduce((s, b) => s + b.size + ecLen, 0);
  const bits: number[] = [];
  for (let right = n - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v = 0; v < n; v++) for (let j = 0; j < 2; j++) {
      const x = right - j, y = ((right + 1) & 2) === 0 ? n - 1 - v : v;
      if (fn(x, y)) continue;
      bits.push(bit(x, y) ^ (MASK[mask]!(x, y) ? 1 : 0));
    }
  }
  assert.ok(bits.length >= total * 8 && bits.length - total * 8 < 8, `数据模块数 ${bits.length} 对得上 ${total} 个码字`);
  const codewords = Array.from({ length: total }, (_, i) => bits.slice(i * 8, i * 8 + 8).reduce((v, b) => (v << 1) | b, 0));
  // 解交错
  let at = 0;
  const longest = Math.max(...blocks.map((b) => b.size));
  for (let i = 0; i < longest; i++) for (const b of blocks) if (i < b.size) b.data.push(codewords[at++]!);
  for (let i = 0; i < ecLen; i++) for (const b of blocks) b.ec.push(codewords[at++]!);
  // 每一块都是合法的里德-所罗门码字：在 α^0 … α^(ecLen-1) 上的值全是 0
  for (const b of blocks) {
    const word = [...b.data, ...b.ec];
    for (let j = 0; j < ecLen; j++) {
      let s = 0;
      for (const c of word) s = gmul(s, T_EXP[j]!) ^ c;
      assert.equal(s, 0, `第 ${j} 个校验子`);
    }
  }
  // 数据：模式、长度、正文
  const stream = blocks.flatMap((b) => b.data).flatMap((byte) => Array.from({ length: 8 }, (_, i) => (byte >> (7 - i)) & 1));
  let p = 0;
  const take = (len: number) => { let v = 0; for (let i = 0; i < len; i++) v = (v << 1) | stream[p++]!; return v; };
  assert.equal(take(4), 0b0100, "字节模式");
  const length = take(version < 10 ? 8 : 16);
  const bytes = Uint8Array.from({ length }, () => take(8));
  return { text: new TextDecoder().decode(bytes), version, mask };
}

const fromHex = (rows: string[], size: number): boolean[][] => rows.map((h) => { const v = BigInt(`0x${h}`); return Array.from({ length: size }, (_, x) => ((v >> BigInt(size - 1 - x)) & 1n) === 1n); });

// ---------------------------------------------------------------- 测试

test("格式信息、版本信息、里德-所罗门：和标准里的已知值一样", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6, 7].map(qrFormatBits), FORMAT_M);
  // 标准表 D.1：版本 7–10 的版本信息
  assert.deepEqual([7, 8, 9, 10].map(qrVersionBits), [0x07c94, 0x085bc, 0x09a99, 0x0a4d3]);
  // 经典算例（1-M 的 HELLO WORLD）：16 个数据码字 → 10 个纠错码字
  const data = [32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17];
  assert.deepEqual([...rsRemainder(data, 10)], [196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
});

test("版本自适应：等级 M 字节模式各版本放得下的字节数，213 个字节以内都能编", () => {
  assert.deepEqual(Array.from({ length: QR_MAX_VERSION }, (_, i) => qrCapacity(i + 1)), [14, 26, 42, 62, 84, 106, 122, 152, 180, 213]);
  assert.deepEqual([0, 14, 15, 26, 27, 42, 43, 122, 123, 213, 214].map(qrVersionFor), [1, 1, 2, 2, 3, 3, 4, 7, 8, 10, null]);
  assert.equal(qrMatrix("x".repeat(214)), null);
  const m = qrMatrix("weixin://wxpay/bizpayurl?pr=AbCdEfGzz")!;
  assert.deepEqual([m.version, m.size, m.modules.length], [3, 29, 29]);
});

test("定位图形、时序线、深色模块都在该在的位置", () => {
  for (const text of ["A", "weixin://wxpay/bizpayurl?pr=AbCdEfGzz", "y".repeat(160)]) {
    const m = qrMatrix(text)!;
    const n = m.size, at = (x: number, y: number) => m.modules[y]![x]!;
    assert.equal(n, 17 + 4 * m.version);
    for (const [ox, oy] of [[0, 0], [n - 7, 0], [0, n - 7]] as const) {
      for (let y = 0; y < 7; y++) for (let x = 0; x < 7; x++) {
        const ring = Math.max(Math.abs(x - 3), Math.abs(y - 3));
        assert.equal(at(ox + x, oy + y), ring !== 2, `定位图形 ${ox},${oy} 的 ${x},${y}`);
      }
    }
    // 定位图形外面一圈是白的
    for (let i = 0; i < 8; i++) { assert.equal(at(7, i), false); assert.equal(at(i, 7), false); assert.equal(at(n - 8, i), false); assert.equal(at(i, n - 8), false); }
    for (let i = 8; i < n - 8; i++) { assert.equal(at(i, 6), i % 2 === 0, "横的时序线"); assert.equal(at(6, i), i % 2 === 0, "竖的时序线"); }
    assert.equal(at(8, n - 8), true);
  }
});

test("独立解码器读回原文：版本 1–10、八种掩模、中文都对；每一块的纠错码都验得过", () => {
  const samples = ["", "A", "weixin://wxpay/bizpayurl?pr=AbCdEfGzz", "dev-pay://order/20261211K3M8Q2ZT5WX7RB4NCD", "短线王 接到微信 ¥9.9",
    ...[14, 26, 42, 62, 84, 106, 122, 152, 180, 213].map((len, i) => Array.from({ length: len }, (_, k) => String.fromCharCode(33 + ((k * 7 + i * 13) % 90))).join(""))];
  const versions = new Set<number>();
  for (const text of samples) {
    const auto = qrMatrix(text)!;
    const back = decode(auto.modules);
    assert.equal(back.text, text);
    assert.deepEqual([back.version, back.mask], [auto.version, auto.mask]);
    versions.add(back.version);
    for (let mask = 0; mask < 8; mask++) {
      const forced = qrMatrix(text, { mask })!;
      assert.equal(forced.mask, mask);
      assert.deepEqual(decode(forced.modules), { text, version: auto.version, mask });
    }
  }
  assert.deepEqual([...versions].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
});

test("两张固定输入的整张矩阵不变（这两张用系统自带的二维码识别器回读过）", () => {
  const cases: [string, number, string[]][] = [
    ["weixin://wxpay/bizpayurl?pr=AbCdEfGzz", 1, ["1fd0087f", "104d8941", "1759de5d", "174b3d5d", "1745445d", "105bd541", "1fd5557f", "000eb000", "146bb425", "15ab1f67", "1af5f2fd", "1724748a", "1648f34a", "00b1f7e5", "18592fb5", "1287909a", "0c64b2c9", "0403176d", "1d4cf709", "03ba52e3", "1a59f5f1", "0013ff17", "1fdc2959", "104fa712", "174cbbf9", "174112bd", "17507e93", "10456530", "1fd3b189"]],
    ["A", 3, ["1fd27f", "105f41", "17455d", "175b5d", "174e5d", "104b41", "1fd57f", "001b00", "16e74b", "0b2bc8", "19da0d", "16827c", "13c924", "001649", "1fd328", "105836", "174df1", "175e7e", "175560", "1044a5", "1fd090"]],
  ];
  for (const [text, mask, rows] of cases) {
    const m = qrMatrix(text)!;
    assert.equal(m.mask, mask);
    assert.deepEqual(m.modules, fromHex(rows, m.size), text);
    assert.equal(decode(fromHex(rows, m.size)).text, text);
  }
});

test("画成 SVG：四周留 4 个模块的白边，深色模块数和矩阵一致；组件有读屏的名字，太长时直说", async () => {
  const m = qrMatrix("weixin://wxpay/bizpayurl?pr=AbCdEfGzz")!;
  const { d, viewSize } = qrSvgPath(m);
  assert.equal(viewSize, 29 + 8);
  const dark = m.modules.flat().filter(Boolean).length;
  const drawn = [...d.matchAll(/M(\d+) (\d+)h(\d+)v1h-(\d+)z/g)];
  assert.equal(drawn.reduce((s, r) => s + Number(r[3]), 0), dark);
  for (const r of drawn) { assert.ok(Number(r[1]) >= 4 && Number(r[1]) + Number(r[3]) <= 33 && Number(r[2]) >= 4 && Number(r[2]) <= 32); assert.equal(r[3], r[4]); }
  await withRenderer(async (r) => {
    const { QrCode } = await r.load("/src/verticals/finance/components/notify/QrCode.tsx");
    const html = r.html(QrCode, { text: "weixin://wxpay/bizpayurl?pr=AbCdEfGzz", label: "接到微信的二维码" });
    assert.match(html, /<svg[^>]*role="img"[^>]*aria-label="接到微信的二维码"/);
    assert.match(html, /fill="#fff"/);
    assert.ok(html.includes(d));
    const long = r.html(QrCode, { text: "x".repeat(300), label: "二维码" });
    assert.ok(!long.includes("<svg") && textOf(long).includes("画不出来"));
  });
});

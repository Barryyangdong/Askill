/**
 * 二维码生成（QR Code Model 2）：只做接微信要的那一种——字节模式、纠错等级 M、版本 1–10 自适应（最多 213 个字节，
 * 接微信的链接用不完）。不引第三方库。
 *
 * 做法照标准（ISO/IEC 18004）：数据码字 → 分块算里德-所罗门纠错码 → 交错 → 蛇形填进矩阵 → 八种掩模里挑扣分最少的 →
 * 写格式信息（版本 7 以上另写版本信息）。测试里有一个独立写的解码器把矩阵读回原文。
 */

/** 纠错等级 M 下各版本的分块：每块纠错码字数、[块数, 每块数据码字数]…… */
const BLOCKS_M: readonly { ec: number; groups: readonly (readonly [number, number])[] }[] = [
  { ec: 10, groups: [[1, 16]] },
  { ec: 16, groups: [[1, 28]] },
  { ec: 26, groups: [[1, 44]] },
  { ec: 18, groups: [[2, 32]] },
  { ec: 24, groups: [[2, 43]] },
  { ec: 16, groups: [[4, 27]] },
  { ec: 18, groups: [[4, 31]] },
  { ec: 22, groups: [[2, 38], [2, 39]] },
  { ec: 22, groups: [[3, 36], [2, 37]] },
  { ec: 26, groups: [[4, 43], [1, 44]] },
];
/** 各版本对齐图形的中心坐标 */
const ALIGN: readonly (readonly number[])[] = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

export const QR_MAX_VERSION = BLOCKS_M.length;
const dataCodewords = (version: number): number => BLOCKS_M[version - 1]!.groups.reduce((n, [count, size]) => n + count * size, 0);
/** 这个版本（等级 M、字节模式）最多放几个字节 */
export const qrCapacity = (version: number): number => dataCodewords(version) - (version < 10 ? 2 : 3);

// ---------------------------------------------------------------- GF(256) 与里德-所罗门

const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255]!;
const mul = (a: number, b: number): number => (a && b ? EXP[LOG[a]! + LOG[b]!]! : 0);

/** 生成多项式 ∏(x − α^i)，i = 0…degree−1；返回去掉最高次项 1 之后的系数（高次在前） */
function rsGenerator(degree: number): Uint8Array {
  const g = new Uint8Array(degree);
  g[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      g[j] = mul(g[j]!, root);
      if (j + 1 < degree) g[j] = g[j]! ^ g[j + 1]!;
    }
    root = mul(root, 2);
  }
  return g;
}

/** 一块数据的纠错码字 */
export function rsRemainder(data: ArrayLike<number>, degree: number): Uint8Array {
  const g = rsGenerator(degree);
  const out = new Uint8Array(degree);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ out[0]!;
    out.copyWithin(0, 1);
    out[degree - 1] = 0;
    for (let j = 0; j < degree; j++) out[j] = out[j]! ^ mul(g[j]!, factor);
  }
  return out;
}

// ---------------------------------------------------------------- 码字

function utf8Bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** 放得下这么多字节的最小版本；放不下返回 null */
export function qrVersionFor(byteLength: number): number | null {
  for (let v = 1; v <= QR_MAX_VERSION; v++) if (byteLength <= qrCapacity(v)) return v;
  return null;
}

/** 数据码字：模式 0100、长度、正文、结束符、补到整字节、再用 0xEC 0x11 交替填满 */
function dataBytes(bytes: Uint8Array, version: number): Uint8Array {
  const total = dataCodewords(version);
  const bits: number[] = [];
  const put = (value: number, length: number) => { for (let i = length - 1; i >= 0; i--) bits.push((value >>> i) & 1); };
  put(0b0100, 4);
  put(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, total * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const out = new Uint8Array(total);
  for (let i = 0; i < bits.length; i++) out[i >>> 3] = out[i >>> 3]! | (bits[i]! << (7 - (i & 7)));
  for (let i = bits.length >>> 3, pad = 0xec; i < total; i++, pad ^= 0xec ^ 0x11) out[i] = pad;
  return out;
}

/** 分块、各块算纠错码、按列交错：先所有块的数据，再所有块的纠错码 */
function interleave(data: Uint8Array, version: number): Uint8Array {
  const spec = BLOCKS_M[version - 1]!;
  const blocks: { data: Uint8Array; ec: Uint8Array }[] = [];
  let at = 0;
  for (const [count, size] of spec.groups) {
    for (let i = 0; i < count; i++) {
      const d = data.subarray(at, at + size);
      blocks.push({ data: d, ec: rsRemainder(d, spec.ec) });
      at += size;
    }
  }
  const out: number[] = [];
  const longest = Math.max(...blocks.map((b) => b.data.length));
  for (let i = 0; i < longest; i++) for (const b of blocks) if (i < b.data.length) out.push(b.data[i]!);
  for (let i = 0; i < spec.ec; i++) for (const b of blocks) out.push(b.ec[i]!);
  return Uint8Array.from(out);
}

// ---------------------------------------------------------------- 矩阵

export interface QrMatrix {
  version: number;
  /** 边长（模块数）= 17 + 4 × 版本 */
  size: number;
  /** 用了哪种掩模（0–7） */
  mask: number;
  /** modules[y][x]：true = 深色 */
  modules: boolean[][];
}

/** 八种掩模：返回 true 的数据模块要翻转 */
const QR_MASKS: readonly ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  (x) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

/** 格式信息的 15 位：纠错等级 M（00）+ 掩模号，BCH(15,5) 后异或 101010000010010 */
export function qrFormatBits(mask: number): number {
  const data = (0b00 << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

/** 版本信息的 18 位（版本 7 以上才有）：版本号 + BCH(18,6) */
export function qrVersionBits(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | rem;
}

class Grid {
  readonly size: number;
  readonly modules: boolean[][];
  /** 功能图形（定位、对齐、时序、格式与版本信息）占着的模块：不放数据、不过掩模 */
  readonly fixed: boolean[][];
  readonly version: number;
  constructor(version: number) {
    this.version = version;
    this.size = 17 + 4 * version;
    this.modules = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
    this.fixed = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
  }
  set(x: number, y: number, dark: boolean): void {
    if (x < 0 || y < 0 || x >= this.size || y >= this.size) return;
    this.modules[y]![x] = dark;
    this.fixed[y]![x] = true;
  }
  /** 定位图形（7×7）连同外面一圈白边 */
  finder(cx: number, cy: number): void {
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
      const d = Math.max(Math.abs(dx), Math.abs(dy));
      this.set(cx + dx, cy + dy, d !== 2 && d !== 4);
    }
  }
  alignment(cx: number, cy: number): void {
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) this.set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
  }
  format(mask: number): void {
    const bits = qrFormatBits(mask);
    const bit = (i: number) => ((bits >>> i) & 1) === 1;
    const n = this.size;
    for (let i = 0; i <= 5; i++) this.set(8, i, bit(i));
    this.set(8, 7, bit(6)); this.set(8, 8, bit(7)); this.set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) this.set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) this.set(n - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) this.set(8, n - 15 + i, bit(i));
    this.set(8, n - 8, true);   // 固定的深色模块
  }
  versionInfo(): void {
    if (this.version < 7) return;
    const bits = qrVersionBits(this.version);
    for (let i = 0; i < 18; i++) {
      const dark = ((bits >>> i) & 1) === 1;
      const a = this.size - 11 + (i % 3), b = Math.floor(i / 3);
      this.set(a, b, dark); this.set(b, a, dark);
    }
  }
  functionPatterns(): void {
    const n = this.size;
    for (let i = 0; i < n; i++) { this.set(6, i, i % 2 === 0); this.set(i, 6, i % 2 === 0); }
    this.finder(3, 3); this.finder(n - 4, 3); this.finder(3, n - 4);
    const centers = ALIGN[this.version - 1]!;
    const last = centers.length - 1;
    for (let i = 0; i <= last; i++) for (let j = 0; j <= last; j++) {
      // 和三个定位图形重叠的角上不画
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      this.alignment(centers[i]!, centers[j]!);
    }
    this.format(0);   // 先占位，挑好掩模再写真的
    this.versionInfo();
  }
  /** 从右下角起两列一组蛇形往上往下填 */
  place(codewords: Uint8Array): void {
    const n = this.size;
    let i = 0;
    for (let right = n - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;   // 跳过竖的时序线
      for (let v = 0; v < n; v++) for (let j = 0; j < 2; j++) {
        const x = right - j;
        const y = ((right + 1) & 2) === 0 ? n - 1 - v : v;
        if (this.fixed[y]![x] || i >= codewords.length * 8) continue;
        this.modules[y]![x] = ((codewords[i >>> 3]! >>> (7 - (i & 7))) & 1) === 1;
        i++;
      }
    }
  }
  applyMask(mask: number): void {
    const fn = QR_MASKS[mask]!;
    for (let y = 0; y < this.size; y++) for (let x = 0; x < this.size; x++) if (!this.fixed[y]![x] && fn(x, y)) this.modules[y]![x] = !this.modules[y]![x];
  }
  /** 标准的四条扣分规则；越小越好读 */
  penalty(): number {
    const n = this.size, m = this.modules;
    let score = 0;
    const line = (get: (i: number) => boolean) => {
      // 规则一：同色连续 5 个以上；规则三：1:1:3:1:1 的定位图形样子、旁边有 4 个白
      let run = 1;
      for (let i = 1; i <= n; i++) {
        if (i < n && get(i) === get(i - 1)) run++;
        else { if (run >= 5) score += run - 2; run = 1; }
      }
      for (let i = 0; i + 11 <= n; i++) {
        const p = (k: number) => get(i + k);
        const core = (o: number) => p(o) && !p(o + 1) && p(o + 2) && p(o + 3) && p(o + 4) && !p(o + 5) && p(o + 6);
        if ((core(0) && !p(7) && !p(8) && !p(9) && !p(10)) || (!p(0) && !p(1) && !p(2) && !p(3) && core(4))) score += 40;
      }
    };
    for (let y = 0; y < n; y++) line((i) => m[y]![i]!);
    for (let x = 0; x < n; x++) line((i) => m[i]![x]!);
    // 规则二：2×2 同色块
    for (let y = 0; y + 1 < n; y++) for (let x = 0; x + 1 < n; x++) {
      const c = m[y]![x];
      if (c === m[y]![x + 1] && c === m[y + 1]![x] && c === m[y + 1]![x + 1]) score += 3;
    }
    // 规则四：深色占比离 50% 每远 5% 扣 10 分
    let dark = 0;
    for (const row of m) for (const c of row) if (c) dark++;
    score += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
    return score;
  }
}

/**
 * 把一段文字编成二维码矩阵。太长（超过 213 个字节）返回 null。
 * `mask`：指定掩模（测试用）；不给就八种都试、取扣分最少的。
 */
export function qrMatrix(text: string, opts: { mask?: number } = {}): QrMatrix | null {
  const bytes = utf8Bytes(text);
  const version = qrVersionFor(bytes.length);
  if (version === null) return null;
  const codewords = interleave(dataBytes(bytes, version), version);
  const build = (mask: number): Grid => {
    const g = new Grid(version);
    g.functionPatterns();
    g.place(codewords);
    g.applyMask(mask);
    g.format(mask);
    return g;
  };
  let best: Grid | null = null, bestMask = 0, bestScore = Infinity;
  const candidates = opts.mask !== undefined ? [opts.mask & 7] : [0, 1, 2, 3, 4, 5, 6, 7];
  for (const mask of candidates) {
    const g = build(mask);
    const score = g.penalty();
    if (score < bestScore) { best = g; bestMask = mask; bestScore = score; }
  }
  return { version, size: best!.size, mask: bestMask, modules: best!.modules };
}

/** 矩阵 → 一条 SVG 路径（每个深色模块一个 1×1 的方块，同一行相邻的并成一段）；`quiet` = 四周留白的模块数 */
export function qrSvgPath(matrix: Pick<QrMatrix, "size" | "modules">, quiet = 4): { d: string; viewSize: number } {
  const parts: string[] = [];
  for (let y = 0; y < matrix.size; y++) {
    const row = matrix.modules[y]!;
    for (let x = 0; x < matrix.size; x++) {
      if (!row[x]) continue;
      let end = x;
      while (end + 1 < matrix.size && row[end + 1]) end++;
      parts.push(`M${x + quiet} ${y + quiet}h${end - x + 1}v1h-${end - x + 1}z`);
      x = end;
    }
  }
  return { d: parts.join(""), viewSize: matrix.size + quiet * 2 };
}

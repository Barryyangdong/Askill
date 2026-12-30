/**
 * 「前面不能是某些字」这类查找，旧手机也能用。
 *
 * 正则里的「往回看」（问号、小于号，再跟感叹号或等号的那种括号）iOS 16.3 和更早的系统不认：
 * 只要写进页面代码，那个文件一载入就报错，整页起不来。所以页面代码里一律不写，要看前文就用这里的两个函数；
 * test/old_browser.test.ts 查源码，vite.config.ts 打包时再查一遍成品。
 */

/** 判断一处要不要：before 是它前面的几个字（最多 12 个），found 是正则找到的那一处 */
export type Allow = (before: string, found: RegExpExecArray) => boolean;
const LOOK_BACK = 12;

/** 逐处找；前文不合要求的那一处不算，从它的下一个字接着找（和写在正则里的结果一样）。find 要带 g */
export function* matchesNotAfter(text: string, find: RegExp, allow: Allow): Generator<RegExpExecArray> {
  let from = 0;
  while (from <= text.length) {
    find.lastIndex = from;
    const found = find.exec(text);
    if (!found) return;
    const ok = allow(text.slice(Math.max(0, found.index - LOOK_BACK), found.index), found);
    from = found.index + (ok ? Math.max(1, found[0].length) : 1);
    if (ok) yield found;
  }
}

/** 逐处替换；前文不合要求的原样留着 */
export function replaceNotAfter(text: string, find: RegExp, allow: Allow, to: (found: RegExpExecArray) => string): string {
  let out = "";
  let done = 0;
  for (const found of matchesNotAfter(text, find, allow)) {
    out += text.slice(done, found.index) + to(found);
    done = found.index + found[0].length;
  }
  return out + text.slice(done);
}

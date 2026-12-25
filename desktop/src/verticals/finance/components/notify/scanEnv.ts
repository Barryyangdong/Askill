/** 接微信时在什么设备上看的这张码：手机上码就在自己手里没法扫，要换一种说法；在微信里打开的还能长按识别 */
export interface ScanEnv {
  /** 手机浏览器 */
  mobile: boolean;
  /** 在微信里打开的（微信内置浏览器） */
  inWechat: boolean;
}

/** 按 UA 和屏宽判断：UA 说是手机，或者触屏且屏宽不到 768 */
export function currentScanEnv(): ScanEnv {
  if (typeof navigator === "undefined" || typeof window === "undefined") return { mobile: false, inWechat: false };
  const ua = navigator.userAgent;
  const handset = /Android.+Mobile|iPhone|iPod|Windows Phone|HarmonyOS.+Mobile|Mobile Safari/i.test(ua);
  const small = (navigator.maxTouchPoints ?? 0) > 0 && window.innerWidth > 0 && window.innerWidth < 768;
  return { mobile: handset || small, inWechat: /MicroMessenger/i.test(ua) };
}

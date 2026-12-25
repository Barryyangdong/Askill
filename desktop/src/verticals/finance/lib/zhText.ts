/**
 * 服务端原话、AI 写的正文和存档里的半角标点换成全角；夹在两个数字中间的（1,234、16:30）和网址里的不动。
 * 只用在显示这一层：存下的原文、数字核对和证据编号都不经过这里。
 */
export const zhText = (s: string): string =>
  s.replace(/(\d?)([,:])(?!\/\/)(\d?)/g, (m, a: string, mark: string, b: string) => (a && b ? m : `${a}${mark === "," ? "，" : "："}${b}`))
    .replace(/\(/g, "（").replace(/\)/g, "）").replace(/;/g, "；");

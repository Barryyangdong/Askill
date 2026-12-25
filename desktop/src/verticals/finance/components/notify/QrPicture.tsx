/**
 * 手机上看的二维码：画成一张图片，长按能存到相册、在微信里能识别（矢量画的那种长按没有这些选项）。
 * 画不了图片的环境（服务端渲染、没有画布）退回矢量的那一个，样子一样。
 */
import { useMemo } from "react";

import { QrCode } from "./QrCode";
import { qrMatrix } from "./qr";

/** 每个模块的边长（像素）和四周的白边（几个模块）：截屏、存图再扫都够清楚 */
const CELL = 10, EDGE = 4;

function qrPng(text: string): string | null {
  const m = typeof document === "undefined" ? null : qrMatrix(text);
  if (!m) return null;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = (m.size + EDGE * 2) * CELL;
  const g = canvas.getContext("2d");
  if (!g) return null;
  g.fillStyle = "#fff";
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.fillStyle = "#000";
  m.modules.forEach((row, y) => row.forEach((dark, x) => { if (dark) g.fillRect((x + EDGE) * CELL, (y + EDGE) * CELL, CELL, CELL); }));
  return canvas.toDataURL("image/png");
}

export function QrPicture({ text, size, label }: { text: string; size: number; label: string }) {
  const src = useMemo(() => qrPng(text), [text]);
  return src ? <img src={src} width={size} height={size} alt={label} data-qr="" className="nc-qr-img" /> : <QrCode text={text} size={size} label={label} />;
}

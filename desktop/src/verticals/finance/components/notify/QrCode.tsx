/** 二维码：把一段文字画成 SVG（qr.ts 自己生成矩阵）。固定白底黑码、四周留 4 个模块的白边，深色主题下也照这样画，扫得出来 */
import { useMemo } from "react";

import { qrMatrix, qrSvgPath } from "./qr";

export function QrCode({ text, size = 200, label, className }: { text: string; size?: number; label: string; className?: string }) {
  const svg = useMemo(() => { const m = qrMatrix(text); return m ? qrSvgPath(m) : null; }, [text]);
  // 太长画不出来（接微信的链接远到不了）：直说，不画一个扫不出来的图
  if (!svg) return <p role="alert" className="text-caption text-error">二维码内容太长，画不出来。先接飞书群、企业微信群或钉钉群。</p>;
  return (
    <svg role="img" aria-label={label} data-qr="" width={size} height={size} viewBox={`0 0 ${svg.viewSize} ${svg.viewSize}`} shapeRendering="crispEdges" className={className} style={{ background: "#fff", borderRadius: 4 }}>
      <rect width={svg.viewSize} height={svg.viewSize} fill="#fff" />
      <path d={svg.d} fill="#000" />
    </svg>
  );
}

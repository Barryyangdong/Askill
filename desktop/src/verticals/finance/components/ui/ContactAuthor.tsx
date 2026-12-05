import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { isImeComposing } from "../../../../core/lib/hotkeys";
import qrUrl from "./contact-author-wechat.png";

/** 作者的微信二维码（仓库主人提供；已去掉图片里的拍摄与设备信息） */
export const CONTACT_QR_SRC: string = qrUrl;

/** 「联系作者」弹窗：微信二维码。点遮罩、按 Esc 或关闭按钮都能关，关掉后焦点回到打开它的按钮 */
export function ContactAuthorDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.focus();
    const key = (e: KeyboardEvent) => { if (isImeComposing(e)) return; if (e.key === "Escape") { e.preventDefault(); onClose(); } };
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("keydown", key); opener?.focus(); };
  }, [open, onClose]);
  if (!open || typeof document === "undefined") return null;
  return createPortal(
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-canvas/60 px-4" data-overlay-open
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={ref} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="contact-author-title"
        className="floating w-full max-w-[300px] p-4 outline-none">
        <div className="mb-3 flex items-center justify-between">
          <h2 id="contact-author-title" className="text-title font-semibold text-1">联系作者</h2>
          <button type="button" onClick={onClose} aria-label="关闭" className="grid h-7 w-7 place-items-center rounded text-3 hover:bg-selected hover:text-1">
            <X className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>
        <ContactAuthorCard />
      </div>
    </div>,
    document.body,
  );
}

/** 弹窗里的内容：二维码和一句说明 */
export function ContactAuthorCard() {
  return <>
    {/* 二维码固定白底：深色主题下也能扫 */}
    <div className="mx-auto w-[208px] rounded-lg bg-white p-2">
      <img src={CONTACT_QR_SRC} alt="作者的微信二维码" width={192} height={188} className="block h-auto w-full" />
    </div>
    <p className="mt-3 text-center text-sm text-1">微信扫一扫，加作者微信</p>
    <p className="mt-1 text-center text-xs text-3">使用问题、功能建议和合作都可以聊</p>
  </>;
}

/** 打开「联系作者」的按钮：外观由调用方给，弹窗状态自己管 */
export function ContactAuthorButton({ className, children, title = "联系作者" }: { className?: string; children: ReactNode; title?: string }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return <>
    <button type="button" aria-label="联系作者" aria-haspopup="dialog" title={title} className={className} onClick={() => setOpen(true)}>{children}</button>
    <ContactAuthorDialog open={open} onClose={close} />
  </>;
}

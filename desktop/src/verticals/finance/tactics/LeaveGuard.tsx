/**
 * 草稿还没保存时拦住离开：站内换到别的栏目先问一句；刷新、关标签页由浏览器自己问。
 * 在「交易模式」这一页里换参数（去战法库挑战法、切页签）不拦，草稿还在。
 */
import { useContext, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { UNSAFE_DataRouterContext as DataRouterContext, useBlocker } from "react-router-dom";
import { X } from "lucide-react";

import { Button } from "@/components/ui/Button";

export function LeaveGuard({ when, what }: { when: boolean; what: string }) {
  // 单独渲染（静态页、测试）时没有数据路由，站内跳转拦不了，也不需要拦
  const routed = useContext(DataRouterContext) !== null;
  useEffect(() => {
    if (!when) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [when]);
  // 路由同一时刻只认一个拦截：有没保存的改动时才登记，平时不占这个位置
  return routed && when ? <RouteGuard what={what} /> : null;
}

function RouteGuard({ what }: { what: string }) {
  const blocker = useBlocker(({ currentLocation, nextLocation }) => currentLocation.pathname !== nextLocation.pathname);
  if (blocker.state !== "blocked") return null;
  // 挂到 body：草稿面板会被整块藏起来（人在战法库挑战法时），问话不能跟着一起看不见
  return createPortal(<LeaveDialog what={what} onStay={() => blocker.reset()} onLeave={() => blocker.proceed()} />, document.body);
}

/**
 * 用浏览器自己的顶层弹层来问：战法操作那几个弹层也在顶层，普通的遮罩盖不过它们，后开的顶层弹层才在最上面。
 * 外壳是透明的整屏一层，里面照全站对话框的样子画。Esc、点遮罩、点关闭都算「留下」。
 */
function LeaveDialog({ what, onStay, onLeave }: { what: string; onStay: () => void; onLeave: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (el && !el.open) el.showModal();
    return () => { if (el?.open) el.close(); };
  }, []);
  return (
    <dialog ref={ref} aria-label="还没保存" data-overlay-open="" onCancel={(e) => { e.preventDefault(); onStay(); }}
      className="m-0 h-full max-h-none w-full max-w-none overflow-visible border-0 bg-transparent p-0 backdrop:bg-transparent">
      <div className="dialog-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onStay(); }}>
        <div className="dialog" style={{ maxWidth: 380 }}>
          <div className="dialog-head">
            <h2 className="dialog-title">还没保存</h2>
            <button type="button" onClick={onStay} aria-label="关闭" className="dialog-close"><X aria-hidden="true" /></button>
          </div>
          <div className="dialog-body"><p className="text-body text-2">{what}还没保存，离开这一页就没了。</p></div>
          <div className="dialog-foot">
            <Button variant="ghost" onClick={onLeave}>不保存，离开</Button>
            <Button variant="primary" onClick={onStay}>留下接着改</Button>
          </div>
        </div>
      </div>
    </dialog>
  );
}

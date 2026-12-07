import { useState, useTransition } from "react";

/**
 * 切换类控件（页签、分段切换）的点击：按钮马上换到新选项，新内容在后台渲染、渲染期间界面不冻住。
 *
 * 换视图常常要挂一整页面板（图表、长表格），同步渲染会卡住点击那一下几百毫秒；包进 transition 后
 * React 分片渲染、可以被打断，旧内容先留着，渲染好了一次换上。渲染期间按钮显示用户点的那一项。
 */
export function useSwitch<T>(value: T, onChange: (v: T) => void): { shown: T; change: (v: T) => void; pending: boolean } {
  const [pending, start] = useTransition();
  const [want, setWant] = useState<{ v: T } | null>(null);
  const change = (v: T) => {
    if (v === value && !pending) return;
    setWant({ v });
    start(() => onChange(v));
  };
  return { shown: pending && want ? want.v : value, change, pending };
}

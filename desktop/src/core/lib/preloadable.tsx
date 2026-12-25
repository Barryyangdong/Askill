/**
 * 按需加载、又能提前取好的组件：代码已经在手时第一次画就是它本身，不先闪一下占位；还没到时先画 `fallback`，到了原地换上。
 *
 * 不用 React.lazy：它即使代码早就取好了，第一次画也要先走一遍占位（占位一旦上屏，React 还会让它至少留几百毫秒）。
 * 取失败（断网、更新后旧文件没了）画 `failed`，没给就一直留着占位；关掉重开时会再取一次。
 */
import { createElement, useEffect, useState, type ComponentType, type ReactNode } from "react";

export interface Preloadable<P extends object> {
  (props: P & { fallback?: ReactNode; failed?: ReactNode }): ReactNode;
  /** 先把代码取下来（取过或正在取就不重复）；失败不抛 */
  preload(): Promise<void>;
}

export function preloadable<P extends object>(load: () => Promise<ComponentType<P>>): Preloadable<P> {
  let ready: ComponentType<P> | null = null;
  let pending: Promise<ComponentType<P>> | null = null;
  const get = () => (pending ??= load().then(
    (component) => (ready = component),
    (error: unknown) => { pending = null; throw error; },
  ));

  function Loaded({ fallback = null, failed, ...props }: P & { fallback?: ReactNode; failed?: ReactNode }): ReactNode {
    const [Component, setComponent] = useState<ComponentType<P> | null>(() => ready);
    const [broken, setBroken] = useState(false);
    useEffect(() => {
      if (Component) return;
      let on = true;
      get().then(
        (component) => { if (on) setComponent(() => component); },
        (error: unknown) => { console.error("页面代码没取到", error); if (on) setBroken(true); },
      );
      return () => { on = false; };
    }, [Component]);
    if (Component) return createElement(Component, props as unknown as P);
    return broken && failed !== undefined ? failed : fallback;
  }
  return Object.assign(Loaded, { preload: () => get().then(() => undefined, () => undefined) }) as Preloadable<P>;
}

import { Component, type ReactNode } from "react";

/**
 * 附带的小块（全站提醒、抽屉里的一段）出错时自己消失，不连累整页。
 * 只给「没有它页面照样能用」的东西套；页面主体出错交给路由的报错页。
 */
export class QuietBoundary extends Component<{ name: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: unknown) { console.error(`[${this.props.name}] 没显示出来`, error); }
  render() { return this.state.failed ? null : this.props.children; }
}

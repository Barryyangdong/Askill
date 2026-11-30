import { type ReactNode } from "react";


interface Props {
  title: string;
  subtitle?: string;
  description?: string;
  actions?: ReactNode;
}

/** 页头：20px 标题 + 一句说明（三级文字）；口径类长说明放标题旁 InfoTip，不写在这里。 */
export function PageHeader({ title, subtitle, description, actions }: Props) {
  return (
    <header className="page-header mb-4 flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <h1 className="workspace-title">{title}</h1>
        {description && <p className="page-description mt-1 max-w-3xl text-body leading-5 text-3">{description}</p>}
        {subtitle && <p className="mt-0.5 max-w-3xl text-body leading-5 text-3">{subtitle}</p>}
      </div>
      {actions && <div className="page-header-actions flex flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

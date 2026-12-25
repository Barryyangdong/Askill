/**
 * 搜索框：全站一个样子 —— 32px 高（sm = 28px）、6px 圆角、左边放大镜，有字时右边一个清空按钮。
 * 只管长相和清空；筛什么由调用方接 onChange。股票代码联想用 SymbolSearch（同一套外观）。
 */
import { forwardRef, type InputHTMLAttributes } from "react";
import { Search, X } from "lucide-react";

import { cn } from "@/lib/utils";

export interface SearchInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size" | "onChange" | "value" | "type"> {
  value: string;
  onChange: (value: string) => void;
  /** 读屏的名字（没有可见标签） */
  label: string;
  size?: "sm" | "md";
  /** 外层的类名（宽度在这里给） */
  className?: string;
}

export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  { value, onChange, label, size = "md", className, placeholder = "搜索", disabled, ...rest }, ref,
) {
  return (
    <span className={cn("search-input", className)} data-size={size}>
      <Search aria-hidden="true" />
      <input ref={ref} {...rest} type="search" aria-label={label} placeholder={placeholder} disabled={disabled} autoComplete="off" spellCheck={false}
        value={value} onChange={(e) => onChange(e.target.value)} />
      {value && !disabled && <button type="button" className="search-input-clear" aria-label="清空" onClick={() => onChange("")}><X aria-hidden="true" /></button>}
    </span>
  );
});

import { useState, useRef, useEffect } from "react";
import { Check, Moon, Sun } from "lucide-react";
import { THEMES, useTheme, type ThemeId } from "@/hooks/useTheme";
import { isImeComposing } from "../../../../core/lib/hotkeys";

/** 主题切换入口：顶栏右侧，点开两项：墨（深色）/ 纸（浅色） */
export function ThemeSwitch() {
  const { theme, setTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (
        panelRef.current && !panelRef.current.contains(e.target as Node) &&
        triggerRef.current && !triggerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !isImeComposing(e)) {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", handleClickOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, [open]);

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        onClick={() => setOpen(!open)}
        aria-label="切换主题"
        title="主题"
        aria-expanded={open}
        aria-haspopup="true"
        className="grid h-7 w-7 place-items-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
      >
        {theme === "ink" ? <Moon className="h-4 w-4" strokeWidth={1.75} /> : <Sun className="h-4 w-4" strokeWidth={1.75} />}
      </button>
      {open && (
        <div
          ref={panelRef}
          className="floating absolute right-0 top-full z-50 mt-1 w-44 p-1"
          role="menu"
          aria-label="选择主题"
        >
          {THEMES.map((t) => {
            const active = theme === t.id;
            return (
              <button
                key={t.id}
                onClick={() => {
                  setTheme(t.id as ThemeId);
                  setOpen(false);
                }}
                role="menuitemradio"
                aria-checked={active}
                className="flex h-8 w-full items-center gap-2 rounded px-2 text-left text-sm hover:bg-muted"
              >
                <span className="flex shrink-0 overflow-hidden rounded-sm border border-border" aria-hidden="true">
                  <span className="h-4 w-2.5" style={{ backgroundColor: t.swatch[0] }} />
                  <span className="h-4 w-2.5" style={{ backgroundColor: t.swatch[1] }} />
                </span>
                <span className="text-foreground">{t.label}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-3">{t.hint}</span>
                {active && <Check className="h-3.5 w-3.5 shrink-0 text-foreground" strokeWidth={1.75} aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

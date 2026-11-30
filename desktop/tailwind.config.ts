import type { Config } from "tailwindcss";
import plugin from "tailwindcss/plugin";

/** token 颜色：裸 HSL 三元组 → 支持透明度修饰（bg-up/15） */
const t = (name: string) => `hsl(var(--${name}) / <alpha-value>)`;

export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // 旧语义名（已在 index.css 里映射到新 token）
        border: t("border"),
        background: t("background"),
        foreground: t("foreground"),
        muted: { DEFAULT: t("muted"), foreground: t("muted-foreground") },
        primary: { DEFAULT: t("primary"), foreground: t("primary-foreground") },
        accent: { DEFAULT: t("accent"), foreground: t("accent-foreground") },
        destructive: { DEFAULT: t("destructive"), foreground: t("destructive-foreground") },
        card: { DEFAULT: t("card"), foreground: t("card-foreground") },
        success: t("success"),
        danger: t("danger"),
        warning: t("warning"),
        info: t("info"),
        // 新 token
        canvas: t("bg-0"),
        panel: t("bg-1"),
        layer: t("bg-2"),
        selected: t("bg-3"),
        line: { DEFAULT: t("line"), strong: t("line-strong") },
        up: { DEFAULT: t("up"), strong: t("up-strong") },
        down: { DEFAULT: t("down"), strong: t("down-strong") },
        flat: t("flat"),
        warn: t("warn"),
        error: t("error"),
        live: t("live"),
      },
      fontFamily: {
        sans: ["var(--font-sans)"],
        num: ["var(--font-num)"],
        mono: ["var(--font-mono)"],
      },
      // 8 级字号。老的 xs / sm / base / lg / xl / 2xl / 3xl 也收进这 8 级，老代码不改先对齐。
      fontSize: {
        micro: ["11px", { lineHeight: "14px" }],
        caption: ["12px", { lineHeight: "16px" }],
        body: ["13px", { lineHeight: "20px" }],
        title: ["15px", { lineHeight: "22px" }],
        page: ["20px", { lineHeight: "28px" }],
        metric: ["22px", { lineHeight: "28px" }],
        hero: ["32px", { lineHeight: "36px" }],
        "2xs": ["11px", { lineHeight: "14px" }],
        xs: ["12px", { lineHeight: "16px" }],
        sm: ["13px", { lineHeight: "20px" }],
        base: ["13px", { lineHeight: "20px" }],
        lg: ["15px", { lineHeight: "22px" }],
        xl: ["20px", { lineHeight: "28px" }],
        "2xl": ["22px", { lineHeight: "28px" }],
        "3xl": ["32px", { lineHeight: "36px" }],
        "4xl": ["32px", { lineHeight: "36px" }],
        "5xl": ["32px", { lineHeight: "36px" }],
      },
      // 字重只用 400 / 500 / 600
      fontWeight: { bold: "600", extrabold: "600", black: "600" },
      // 徽章 2 / 按钮输入框 4 / 面板 6 / 浮层 8。rounded-full 只给状态圆点。
      borderRadius: {
        xs: "2px", sm: "2px", DEFAULT: "4px", md: "4px", lg: "6px", xl: "8px", "2xl": "8px", "3xl": "8px",
      },
      boxShadow: {
        glass: "none",
        glow: "none",
        float: "var(--shadow-float)",
      },
      height: { control: "32px", "control-sm": "28px", touch: "44px" },
      transitionDuration: { DEFAULT: "120ms", drawer: "180ms" },
      transitionTimingFunction: { DEFAULT: "cubic-bezier(.2, 0, 0, 1)" },
    },
  },
  plugins: [
    require("@tailwindcss/typography"),
    // 文字层级只有 4 个颜色：text-1 主、text-2 次、text-3 三级（≥12px）、text-4 禁用。不用透明度修饰文字色。
    plugin(({ addUtilities }) => {
      addUtilities({
        ".text-1": { color: "hsl(var(--text-1))" },
        ".text-2": { color: "hsl(var(--text-2))" },
        ".text-3": { color: "hsl(var(--text-3))" },
        ".text-4": { color: "hsl(var(--text-4))" },
        ".bg-0": { "background-color": "hsl(var(--bg-0))" },
        ".bg-1": { "background-color": "hsl(var(--bg-1))" },
        ".bg-2": { "background-color": "hsl(var(--bg-2))" },
        ".bg-3": { "background-color": "hsl(var(--bg-3))" },
      });
    }),
  ],
} satisfies Config;

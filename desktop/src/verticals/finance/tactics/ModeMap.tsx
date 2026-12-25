import type { ModeRefInfo, ModeView } from "@/lib/tactics";

export function ruleUrl(mode: ModeView, ref?: ModeRefInfo, create = false) {
  const q = new URLSearchParams({ m: mode.id });
  if (create) q.set("new", "1");
  if (ref?.kind === "preset") q.set("preset", ref.id);
  if (ref?.kind === "tactic") {
    q.set("tactic", ref.id);
    if (ref.version != null) q.set("version", String(ref.version));
  }
  if (!ref && !create) q.set("lib", "preset");
  return "/modes?" + q.toString();
}

import { storageGet, storageSet } from "@/lib/storage";
import { labApi } from "@/lib/tacticLab";
import { DEFAULT_RUN_SETTINGS, tacticsApi, type RunSettings, type TacticAst } from "@/lib/tactics";
import { parseSettings } from "./settingsModel";

const KEY = "tactics-run-settings";
export const readTacticSettings = () => parseSettings(storageGet(KEY), { ...DEFAULT_RUN_SETTINGS, range: { months: 12 } });
export const rememberTacticSettings = (settings: RunSettings) => storageSet(KEY, JSON.stringify(settings));

/** 保存成功后只验证这次存下来的版本。第二步失败也要回到已保存状态，不能重复创建战法。 */
export async function saveTacticDraft(
  id: string | null, version: number, tactic: TacticAst, settings: RunSettings, runNow: boolean,
) {
  const result = await tacticsApi.save({ ...(id ? { id } : {}), base_version: version, tactic });
  if (!result.ok) return result;
  const source = { kind: "tactic" as const, id: result.id, version: result.version };
  const target = { tactic_id: result.id, version: result.version };
  let job: Awaited<ReturnType<typeof tacticsApi.run>> | undefined;
  let reason = "";
  if (runNow) {
    try {
      const check = await labApi.preflight(target, settings);
      if (check.ready) job = await tacticsApi.run(target, settings);
      else reason = check.blockers.join("。") || "回测数据暂不可用。";
    } catch (e) { reason = e instanceof Error ? e.message : "请刷新并核对回测状态。"; }
  }
  return { ...result, source, job, reason };
}

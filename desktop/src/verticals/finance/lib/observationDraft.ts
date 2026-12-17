import { readDraft, writeDraft } from "./drafts.ts";
import { OBS_MODES, type ObsMode, templateOf } from "./observationForm.ts";
import { workspaceReturn } from "./workspaceJourney.ts";

export type ObservationDraft = {
  symbol: string;
  thesisId: string;
  statement: string;
  template: string;
  threshold: string;
  mode: ObsMode;
  due: string;
  source: string | null;
  needsReview: boolean;
};

/** 入口标识不随表单里改股票而变。归属与存续期由会话草稿库统一处理。 */
export function observationSlot(params: URLSearchParams) {
  const symbol = params.get("symbol") ?? "";
  const thesisId = params.get("thesis") ?? "";
  const id = params.get("id") ?? "";
  const key = "observation-form:" + JSON.stringify([symbol, thesisId, id]);
  const legacy = ["observation-new", symbol, thesisId, id].join(":");
  const empty: ObservationDraft = {
    symbol, thesisId, source: workspaceReturn(params.get("returnTo")),
    statement: "", template: "text", threshold: "", mode: "once", due: "", needsReview: false,
  };
  return { key, legacy, empty };
}

type Slot = ReturnType<typeof observationSlot>;

/** 只恢复整份已知格式。旧版只有文字，不能推断标的和监测意图。 */
export function readObservationDraft(slot: Slot): ObservationDraft | null {
  const raw = readDraft(slot.key);
  const legacy = readDraft(slot.legacy);
  if (!raw && !legacy) return null;
  let value: Partial<ObservationDraft> & { version?: number } = {};
  if (raw) {
    try { value = JSON.parse(raw) ?? {}; } catch { /* 保留已知正文，等待核对 */ }
  }
  const { symbol, thesisId, statement, template, threshold, mode, due, source, needsReview } = value;
  if (value.version === 1 && typeof symbol === "string" && typeof thesisId === "string" &&
      typeof statement === "string" && typeof template === "string" && templateOf(template).key === template &&
      typeof threshold === "string" && typeof mode === "string" && Object.hasOwn(OBS_MODES, mode) &&
      typeof due === "string" && (!due || (/^\d{4}-\d{2}-\d{2}$/.test(due) && Number.isFinite(Date.parse(due)) && new Date(due).toISOString().startsWith(due))) &&
      (source === null || (typeof source === "string" && workspaceReturn(source) === source)) && typeof needsReview === "boolean") {
    return { symbol, thesisId, statement, template, threshold, mode, due, source, needsReview };
  }
  return { ...slot.empty, statement: typeof statement === "string" ? statement : legacy, needsReview: true };
}

/** 同步写入，切页、刷新前不依赖下一次渲染。空表单等同清掉这一份。 */
export function writeObservationDraft(slot: Slot, form: ObservationDraft | null) {
  const dirty = form && Object.keys(slot.empty).some(key => {
    const field = key as keyof ObservationDraft;
    return field !== "source" && form[field] !== slot.empty[field];
  });
  writeDraft(slot.key, dirty ? JSON.stringify({ version: 1, ...form }) : "");
  writeDraft(slot.legacy, "");
}

/** 关联论点只对原股票有效。不同指标的数字也不能直接套用，即使单位都是元。 */
export function changeObservation(form: ObservationDraft, change: Partial<ObservationDraft>): ObservationDraft {
  const next = { ...form, ...change };
  if (form.symbol !== next.symbol) next.thesisId = "";
  if (templateOf(next.template).metric !== templateOf(form.template).metric) next.threshold = "";
  return next;
}

type EditDraft = { text: string; updatedAt: string | null };

/** 修改正文时只存文字和开始编辑时的版本。重新进入页面也不能覆盖另一窗口更新的记录。 */
export function readObservationEdit(id: string): EditDraft | null {
  const current = readDraft("observation-edit-v2:" + id);
  if (current) {
    try {
      const saved = JSON.parse(current);
      if (typeof saved?.text === "string") {
        return { text: saved.text, updatedAt: typeof saved.updatedAt === "string" ? saved.updatedAt : null };
      }
    } catch { /* 改用旧版文字，不能假设与最新版本一致 */ }
  }
  const text = readDraft("observation-edit:" + id);
  return text ? { text, updatedAt: null } : null;
}

export function writeObservationEdit(id: string, next: EditDraft | null) {
  writeDraft("observation-edit-v2:" + id, next ? JSON.stringify(next) : "");
  writeDraft("observation-edit:" + id, "");
}

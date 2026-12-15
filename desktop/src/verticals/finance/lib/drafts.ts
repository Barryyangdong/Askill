/**
 * 输入框草稿（core/lib/draftStore.ts）的归属：本机版只有一个人，统一记在 local 名下。
 * 这里不引 React；组件用 lib/useDraft.ts。
 */
import { configureDrafts } from "../../../core/lib/draftStore.ts";

configureDrafts({ scope: () => "local" });

export { clearDraft, draftId, flushDrafts, readDraft, writeDraft } from "../../../core/lib/draftStore.ts";

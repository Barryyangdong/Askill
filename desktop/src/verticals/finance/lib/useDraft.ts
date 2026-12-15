/**
 * 会自己保管草稿的输入框状态：`const [text, setText, clear] = useDraft("observation-new")`，用法同 useState("")。
 * 规则见 core/lib/draftStore.ts，归属见 lib/drafts.ts。
 */
import "./drafts.ts";

export { useDraft } from "../../../core/lib/useDraft.ts";
export { clearDraft, draftId, flushDrafts, readDraft, writeDraft } from "./drafts.ts";

/**
 * 提示词只在用到时渲染:各入口 import 时一份都不读 prompts/。
 * 目录坏了要由 API 启动检查与 doctor 报出来(validatePromptCatalog + checkDebatePrompts),
 * 不能在 import 时就崩 —— 那样 doctor 自己都起不来,用户看不到哪里坏了。
 */
import assert from "node:assert/strict";
import test from "node:test";

import { promptCatalogLoaded } from "../src/prompt_catalog.ts";

test("import 金融插件、服务层、doctor、各 AI 功能模块时不读提示词目录", async () => {
  await import("../src/finance/register.ts");
  await import("../src/service.ts");
  await import("../src/doctor.ts");
  await import("../src/chat.ts");
  await import("../src/debate.ts");
  await import("../src/finance/stages.ts");
  await import("../src/finance/shortline/review.ts");
  await import("../src/finance/shortline/weekly_review.ts");
  await import("../src/finance/mentor_stock.ts");
  await import("../src/finance/mentor_chat.ts");
  await import("../src/finance/mentor_daily.ts");
  await import("../src/finance/mentor_views.ts");
  await import("../src/finance/mentor_journal.ts");
  await import("../src/finance/mentors.ts");
  assert.equal(promptCatalogLoaded(), false);
  const { checkDebatePrompts } = await import("../src/debate.ts");
  assert.equal(checkDebatePrompts(), 7);
  assert.equal(promptCatalogLoaded(), true);
});

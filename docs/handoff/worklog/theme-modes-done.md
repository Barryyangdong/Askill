# 题材页两种模式：完成记录（2026-11-30）

分支 `askill-review-fixes`。用本机真实行情（复盘日 2026-11-27）在 1440×900、1920×1080、375×812 下截图自查。

## 1. 看板框架改成通用
盘面沉浸式原来把 7 个场景、面板清单写死在框架里。这次抽出来，盘面和题材共用：
- `immersive/shell.tsx`：`useSceneShell({ count, route, group, root })`，包括场景状态机、横向滑动、真全屏、巡航、快捷键（数字键按场景数登记）、Esc 分层和退出回原位；`SceneSlide` 也在这里。
- `sceneState.ts`：`sceneReducer(count)`、`toScene / sceneOffset / mountedScenes / sceneFromSearch` 都能传场景数（默认 7）；`BoardRoute { board, page, keys }` 管进出地址，`immersiveHref / exitHref / canGoBack` 都能传。
- `TopBar` 接受 `scenes / label / slot / hints`；`SceneGrid`、`TileDef` 对上下文做了泛型；`PanelFocus` 拆出通用的 `FocusFrame`；`ImmersiveEntry` 接受 `route`。
- 盘面沉浸式的行为没变（`immersive_state`、`hotkeys`、`review_panels` 全过）。

## 2. 题材面板注册表（单一来源）
`shortline/themeBoard.ts` 登记了 10 个面板：格局、轮动矩阵、强度、目录、读数、走势、成分股、驱动线索、消息、预期与实测。每个面板记下场景格子（1–3）和信息流位置（页头 / 左栏 / 右栏某章）。`themeBoardIssues()` 自检重复、越界、重叠、漏排；单测还核对看板场景的格子集合和注册表一致。
读数规则在 `shortline/themeReadings.ts`（纯函数）：格局一句话按主线、次线、新出现、回流、退下拼，另有每章一句话、题材强度。缺数的段不写，不写成 0。
取数从 `ThemeReviewTab` 抽到 `shortline/themeDeskData.ts` 的 `useThemeDesk`，题材页和看板共用同一份缓存。

## 3. 信息流（题材页）
- 页头加格局条：一句话加前 5 名题材（点一下切题材）。宽度不到 1080 时只留那句话。
- 右栏的「成分股 / 题材消息 / 预期与实测」三个 Tab 改成按章滚动：读数与走势 → 成分股 → 驱动线索 → 题材消息 → 预期与实测。每章先放一句话读数，再放面板。目录吸顶，跟着滚动高亮当前章，下划线按章内阅读进度推进。Shift+↓ / ↑ 跳章，J / K 仍是切题材。
- 驱动线索从折叠的 details 改成独立一章，先列 8 条，可展开。题材消息滚到附近才挂载（发请求）。
- 页头右上角新增「沉浸式 F」按钮（题材管理页不显示）。

## 4. 沉浸式（`/shortline/themes/immersive`）
- 4 个场景：0 总览（格局 · 轮动矩阵 · 走势 · 强度 · 成分股）、1 题材轮动、2 题材详情、3 消息与预期。
- 顶栏中间是题材切换（‹ 题材 ›，J / K 按题材强度的顺序切），场景导航每格显示一个读数。状态写「11-27 收盘」：题材读数按复盘日的收盘归因计算，盘中也不写「盘中」。
- 题材、样本日都写进地址。在看板里换了题材，退出时回到题材页的那个题材；没换就直接后退，回到原来的位置。
- 修了一处竞态：刚切完场景、地址还没写回时按 J，会把场景改回旧的。现在换题材时，地址里的场景以看板当前的场景为准。

## 5. 验证
- desktop：`tsc` 和 `vite build` 都通过。`node --test --test-concurrency=1 test/*.test.ts`：722 例，720 过，2 例失败（`开发服务按原始字节提供公开档案`、`研判保留收盘事实…`）。这两例在不带本轮改动时同样失败，属于本机原有问题。上次基线里的 `kline_http_compat` 本机有 .venv，这次通过。
- 新增 `test/theme_board.test.ts`（6 例），改了 `hotkeys.test.ts`（数字键改由外壳登记）、`lazy_routes.test.ts`（多一个懒加载路由）。

## 6. 遗留
- 在看板里点题材目录里的「来源」题材（`source:` 开头的 themeId）时，看板不取来源成分名单，成分股可能为空。题材页的管理视图不受影响。
- 消息与预期那一屏内容少的时候留白比较多，可以考虑把驱动线索也放进来，或者改成三列。
- 看板 1440 以下会分页（沿用盘面的规则），只粗看了一眼。

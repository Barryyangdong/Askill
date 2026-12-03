# 研究栏目深度优化（opt/research）

分支 `opt/research`，基于 origin/main（becf3d5）。范围：题材与产业、产业信号、模式研究、历史验证、研报资料、研究记录、候选筛选。按 PLAYBOOK 12 条体检。

## 结论：七页收成三组

| 原来 | 现在 | 做法 |
|------|------|------|
| 题材与产业 `/sectors` + 板块页 `/sectors/:key` | 「产业链」一页 | 左侧常驻全部板块、右侧研究步骤；`/sectors` 直接跳到上次看的板块 |
| 产业信号 `/signals` | 并进「产业链 · AI 算力」的「产业信号」视图 | 页面撤掉，旧地址跳 `/sectors/ai-computing?view=signal`（单独提交 bd6c791） |
| 模式研究 `/modes` | 分段：经典战法 / 我的规则 | 删掉和候选筛选重复的条件表单 |
| 候选筛选 `/candidates` | 改名「条件筛选」，保留，成为唯一写条件的地方 | 新增一句话写条件、「存成模式规则」、`?rule=` 修订 |
| 历史验证 `/backtest` | 保留（AGENTS 6.1 只有 Agent 对话入口） | 标题对齐导航 |
| 研报资料 `/my-reports` + 研究记录 `/notes` | 「资料库」一组，两页之间子导航切换 | 列表上首屏、上传收进顶栏 |

「题材与产业」和复盘的「题材」：两者不重复。复盘题材是盘面驱动（当天涨停、梯队、轮动），产业链是方法驱动（每个板块一套让 AI 读研报的分步提示词，不填内容）。重复的只是名字，所以页面改叫「产业链」，侧栏也建议改名（见下）。

## 每块做了什么

### 产业链（3404319、bd6c791）
- `pages/SectorDetail.tsx` 改成 `SectorDesk`：左栏板块列表（当前项左侧 2px 强调色条），右栏板块头（定位、已核实环节）+ 研究步骤列表；窄屏用下拉切换。
- 记住上次看的板块（`research-last-sector`）和每个板块上次做到第几步（发给 Agent / 复制时记），步骤上标「上次到这一步」。
- GPU 租金面板抽成 `components/GpuRentPanel.tsx`，挂在 `SECTOR_SIGNALS["ai-computing"]`；以后加信号在这张表里登记到对应板块。
- `pages/Signals.tsx` 只剩跳转；`WorkspaceNavigation` 去掉产业链那排子导航。

### 模式研究 + 条件筛选（efce3a7）
- 体检发现：模式研究的「自定义规则」条件表单和候选筛选是同一套字段，后端都走 `candidatePool`。现在条件只在条件筛选写，模式研究只负责组合、留存快照、盘中自动留存。
- 条件筛选：一句话写条件（复用 `parseModeDraft`）、「存成模式规则」（规则名 + 保存，修订时显示「存为 vN+1」，旧版本留在组合和快照里）；范围是「我的持仓」时不能存成规则（后端本来也拒）。
- 模式研究：分段视图「经典战法 / 我的规则」，进门落到上次视图（`research-modes-view`，带 `run`/`mode` 参数时进规则、带 `pattern` 进战法）；规则写成一行人话（`describeModeQuery`）；没有规则时三步起步 + 两个预设。
- `lib/candidates.ts` 加 `formToModeQuery` / `modeQueryToForm`；`lib/modeStudio.ts` 加 `describeModeQuery` / `latestRules`；`lib/workspaceJourney.ts` 给 `/modes` 加 `view`、`/candidates` 加 `rule`，返回链接不丢。
- 视觉：GlassCard、rounded-lg、text-primary、bg-card 换成 Panel 和规范 token；候选分组改筛选 Chip；PatternLab 同步清理。

### 资料库（b7b47ab）
- `WorkspaceNavigation` 给 `/my-reports`、`/notes` 加子导航「研报资料 / 研究记录」；模式组「候选筛选」改叫「条件筛选」。
- 研报资料：上传是顶栏主按钮，文件可拖进整页；材料任务没勾选时只占一行（有进行中、已完成、带 `?run=` 时展开）；列表加文件名 / 代码筛选；空状态三步起步。处理函数（submitTask、upload、preview 等）没动。
- 研究记录：类型筛选改带计数的 Chip，类型标签统一中性灰（原来天蓝、紫色违反规范）；反思框去掉紫色；空状态三步起步。

### 数据口径与性能（8656148）
- `orchestrator/src/finance/mode_studio.ts`：快照的 `results` 不再重复存逐只读数（samples 已有一份）；快照上限 1000，超过丢最旧的。原来盘中自动留存每 15 分钟一份，文件随天数线性变大，每个周期整份读写。

## 需要 settings-ia 线改的导航（我没动 `lib/nav.ts`、`router.tsx`、`lib/commandItems.ts`、`components/layout/*`）

建议「研究」栏目从 5 个 + 2 个 related 收成 4 个：

```ts
{ label: '研究', icon: 'FlaskConical', pages: [
  page('/sectors','产业链','LayoutGrid'),                       // 原「题材与产业」；activePaths 加 '/signals'
  { ...page('/modes','模式研究','FlaskConical'), activePaths: ['/candidates'] },
  page('/backtest','历史验证','Activity'),
  { ...page('/my-reports','资料库','FileText'), activePaths: ['/notes'] },  // 研报资料 + 研究记录
] },
```

- `/signals`、`/signals/:tab` 路由可以留着（页面本身就是跳转），或直接在 router 里换成 `Navigate`。`workspaceRoutes.ts` 的 `/signals` 留着保证旧链接。
- `related` 里的 `/signals`、`/candidates` 去掉（`/candidates` 归到模式研究的 activePaths）。`test/candidates.test.ts` 有一条断言 related 里有 `/candidates`，改导航时一起改。
- ⌘K（commandItems / CommandPalette）里「产业信号」入口指向 `/sectors/ai-computing?view=signal`；板块条目 `sub: "产业"` 可改「产业链」。
- 资料库子导航现在只在 `/my-reports`、`/notes` 出现；如果侧栏仍分开列两项，这排子导航和侧栏重复，届时二选一。

## 颠覆性建议（没做，需要拍板）
1. **模式研究和历史验证合并成一页**：经典战法、我的规则、历史验证三个分段。没做的原因：回测页的 `?pattern=` 是「带入实验草稿」，经典战法的 `?pattern=` 是「选中战法」，同一路由下会打架；另外回测是长会话，放进分段切走会丢输入状态。要做需要先把回测的预填参数改名（如 `?draft=pattern:leader`）。
2. **条件筛选的「方案」和模式「规则」合并**：两者都是「一组条件」，方案存在本机偏好（可含持仓范围），规则在后端带版本。合并后条件筛选只留「规则」，持仓范围单独处理。涉及旧方案迁移，没做。
3. **研究记录的反思审计挪到 AI 侧栏**：页面上的「反思审计」本质是对一段文字问 AI，和右侧 AI 面板重复。
4. **产业链的提示词改成可追踪进度**：现在只记「上次到第几步」；如果用户常用，可以把每一步的 AI 回答直接挂在步骤下面（现在要去研究记录里找）。

## 测试
- 新增 `desktop/test/research_desk.test.ts`（渲染后断言用户看得到的内容）：产业链左右两栏和信号视图、产业信号旧地址跳转、模式研究两个视图、条件筛选新入口、规则 ↔ 表单互转、资料库子导航和研报页首屏。
- 改了的旧断言：`sector_prompts`、`workspace_visual`、`audit_round3`、`public_workspace_flow`（GPU 面板挪文件）、`workspace_phase2_handlers`（ModeStudio 带 `view=rules`、Candidates 注入路由）、`workspace_navigation`（`/notes` 有资料库子导航）。
- 跑过（`node --test --test-concurrency=1`）：desktop 相关 27 个文件 129 例全过；orchestrator `mode_studio`、`candidates` 22 例全过；`desktop` 和 `orchestrator` 的 `tsc --noEmit` 都通过。没跑全量。

## 没做完 / 要真实环境确认
- 没起页面截图自查（PLAYBOOK 要求不起开发服务器）；产业链两栏、研报页拖拽高亮、模式研究分段需要在真实页面看一眼。
- 顶栏交易日翻页（第 6 条）不适用：这几页不按交易日看数据。经典战法的样本日和观察日仍写在结果里。
- 表格排序（第 7 条）：条件筛选按代码排、明确不排名（有测试守着），没加排序；观察快照表也没加。
- `pattern-history.json`、`pattern_lab` 观察记录也是只追加不设上限，但只在手动点击时写，增长慢，没改。
- 观察快照超过 1000 份丢最旧的：如果仓库主人认为快照属于「只追加不覆盖」的范围，改成按月归档而不是丢弃。

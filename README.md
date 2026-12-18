<p align="center"><b>简体中文</b> | <a href="README_en.md">English</a></p>

<p align="center"><img src="assets/askill/avatar.png" width="96" height="96" alt="短线王标志：字母 K，竖画是一根 K 线"></p>

# 短线王（Askill）

**把每天的复盘，做成第二天能对账的功课。**

短线王是可接入多种 Agent 大脑的本地 A 股短线复盘与跟踪工作台。盘中看竞价强弱、异动和情绪路径，收盘后一屏读完连板天梯、晋级率、题材轮动和资金去向，再把判断写成条件，下一个交易日收盘自动对账。数字由程序从公开数据算出，AI 只负责解读，每个数字都要经得起核对。

![短线王沉浸式复盘看板：今日结论、连板天梯、题材强度、晋级漏斗和昨日涨停反馈同屏](assets/askill/market-immersive.webp)

[安装](#安装) · [看实际界面](#界面预览) · [导入 WorkBuddy 技能](#workbuddy-skill) · [文档](#文档)

<p align="center">
  <a href="LICENSE"><img alt="License: Apache-2.0" src="https://img.shields.io/badge/license-Apache--2.0-blue"></a>
  <a href="CHANGELOG.md"><img alt="源码版本 v2.14.0" src="https://img.shields.io/badge/source-v2.14.0-F35D2B"></a>
  <img alt="A 股短线" src="https://img.shields.io/badge/market-A%20%E8%82%A1-c92a2a">
  <img alt="204 个数据端点" src="https://img.shields.io/badge/data-204%20endpoints-2f9e44">
  <img alt="AI：Claude Code、Codex、WorkBuddy 或模型 API" src="https://img.shields.io/badge/AI-Claude%20Code%20%7C%20Codex%20%7C%20WorkBuddy%20%7C%20API-black">
</p>

## 界面预览

以下为 2026 年 11 月 30 日收盘后的实际界面，数据是当天的公开行情，没有接入 AI。

### 盘面：一句结论、一条指标带、六章信息流

![短线王盘面复盘：今日结论、带分位的指标带、上证分时、涨跌停家数和主要指数](assets/askill/market-review.webp)

### 题材：轮动矩阵和题材详情并排

![短线王题材页：近 5 日轮动矩阵、人形机器人的读数、走势对照和成分股](assets/askill/themes.webp)

### 题材看板：切题材不离开大屏

![短线王题材沉浸式看板：题材格局、轮动矩阵、走势对照、题材强度和成分股](assets/askill/theme-immersive.webp)

### 浅色「纸」主题与手机

<p>
  <img src="assets/askill/market-paper.webp" alt="浅色主题下的短线王盘面" width="560">
  <img src="assets/askill/market-mobile.webp" alt="手机上的短线王盘面" width="220">
</p>

## 安装

三种方式任选其一。都在自己的电脑上运行，页面地址是 http://127.0.0.1:5940。

<a id="workbuddy-skill"></a>

### 用 WorkBuddy 技能安装

1. 下载 [WorkBuddy 技能上传包](https://raw.githubusercontent.com/Barryyangdong/Askill/main/assets/askill/Askill-WorkBuddy-Skill.zip)。在 WorkBuddy 选择「技能 → 添加技能 → 上传技能」，选中下载的 ZIP。本地交付文件名为 `Askill-Skill-2.5.0.zip`，上传上限为 3 MB。
2. 这版 Skill 可以校验并复用已安装的 2.5.0 工作台，也可以校验本仓库的配套源码；启动工作台后先更新到 GitHub 上最新的正式版本，更新失败就照常用当前版本。游资的成交、持仓和成交日前后的发言摘录随仓库公开（附原帖链接）；原帖全文、原图及 OCR 归档保留在本机。需要查阅这些原始资料时，将配套完整包 `Askill-2.5.0.zip` 放在 WorkBuddy 能读取的本机目录。
3. 在工作空间发送「启动短线王，接入 WorkBuddy，并在工作台验证一次对话。」有配套完整包时，可在消息中附上它的本机路径。如需登录，在官方页面完成本人授权，保持工作台标签页打开，验证结果会回到同一页。

要在外面用手机看，发送「给我短线王的手机访问链接」，用手机浏览器打开返回的完整链接；电脑需要保持开机、联网，用完发送「关闭手机穿透」。详见[手机访问说明](skills/askill/references/mobile-access.md)和[技能说明](skills/askill/SKILL.md)，维护者打包见 [docs/release/workbuddy.md](docs/release/workbuddy.md)。

### 从源码安装

需要 Node.js ≥ 22.18（推荐 24 LTS）、Python ≥ 3.11（推荐 3.12）和 Git；Windows 11、macOS、Linux 都能跑，Windows 不要求 WSL。

Windows（PowerShell / CMD）：

```bat
git clone https://github.com/Barryyangdong/Askill.git Askill
cd Askill
scripts\setup-windows.cmd
scripts\start.cmd
```

macOS / Linux：

```bash
git clone https://github.com/Barryyangdong/Askill.git Askill
cd Askill
scripts/setup
scripts/start
```

- setup 创建 `.venv`、安装依赖、初始化私有数据目录并运行体检；start 同时启动本机 API 与页面，按 Ctrl+C 一起关闭。
- 默认端口被占用时会自动换一个并在终端说明，以终端打印的地址为准。端口、Node 的 TypeScript 支持等细节见[安装与启动](docs/install.md)。

### 免安装包

正式版本打标签时，CI 为 Windows x64 和 macOS 14 及以上（Apple 芯片、Intel）各构建一份免安装包，自带 Node 和 Python，附在同名 GitHub Release 上。解压后双击启动文件即可。说明见[安装与启动 · 免安装包](docs/install.md)。

不提供 Mac 原生客户端；`desktop/` 是浏览器前端目录。在云端电脑或局域网里打开见[远程访问与局域网访问](docs/remote-access.md)，从 v1.x 升级见[从旧版升级](docs/upgrade-from-v1.md)。

## 能做什么

- **盘面复盘**：一句按规则生成的结论、一条带近 20 日分位的指标带，再按六章展开情绪、涨停与接力、题材与资金、风险与验证；按 Shift+F 切到沉浸式看板，适合收盘后放在第二块屏幕上。
- **题材轮动**：近 5 / 10 个交易日每个题材每天几只涨停，主线、次线、新出现、回流、退下一眼分开；点进题材看读数、走势对照、成分股和消息。
- **盯盘与对账**：盯盘页是一块看板，21 个面板自由拖动缩放、存成多套模版，题材名点一下同组面板联动；错过盘中可从 09:25 起按 1×、2×、4× 回放；每块数据写明当下用的行情源。另有持仓与自选、昨日梯队、盘中异动、竞价强弱和 6 个时点的情绪路径；收盘后写下的条件在下一个交易日 09:15 锁定、收盘自动核对，累积近 60 个交易日的战绩。
- **AI 复盘可核对**：情绪、资金、题材、龙虎榜、龙头五段，每个数字由程序分三档核对，证据编号能点开回看原始那一行。不荐股、不预测涨跌、不给买卖时机。
- **交易日志**：每笔交易自动对上入场那天的情绪档和板位，按打法、是否按计划分组看胜率，纪律逐条检查。只在本机。
- **交易模式**：把买卖规则分层写成战法（指标目录 144 项，分大盘、题材、个股盘后、个股盘中、持仓、账户六层），可以加盘中买点组按 1 分钟线在盘中成交，卖点有断板、止损止盈、跌破分时均价、题材退潮和自定义条件；程序按规则回测，给出胜率、盈亏比、样本去向和逐笔明细。再把几条战法配上仓位档位、名额、风控（收盘后或盘中判）和开仓判定组成模式，回测资金曲线和最大回撤，启用记账后每天收盘记一笔模拟账本，并列出下一个交易日按规则的清单。自带 12 条预设战法，都是示例参数。规则是你自己定的，数字都由程序算、不经过模型；日线行情最早从 2022-01-04 起，盘中指标只覆盖当日或前两日触及过涨停的沪深股票，封单金额只有本机留过涨停池快照的日子才有。
- **研究与数据**：A 股、港股、美股六阶段个股研究，多空辩论、事件回看和用自然语言描述规则的回测；204 个数据端点（35 层），其中 15 个短线专用；定时提醒可推到系统通知或飞书、企业微信、钉钉群。

完整功能说明见[功能总览](docs/features/README.md)：[盯盘、复盘与提醒](docs/features/shortline.md)、[交易日志](docs/features/journal.md)、[研究工具](docs/features/research.md)、[数据与市场](docs/features/data.md)。仓库自带 23 位游资整理后的打法和公开案例，见[人物方法与公开来源](docs/mentor-method-sources.md)。

## 支持的 AI

| AI | 需要准备 |
|---|---|
| Claude Code 订阅 | 本机安装 Claude Code，并用 claude.ai 订阅登录 |
| Codex 订阅 | 本机安装 OpenAI 官方 Codex CLI（0.160.0 及以上），并用 ChatGPT 账号 `codex login` 登录 |
| WorkBuddy / CodeBuddy | 本机已安装并登录的 WorkBuddy 桌面版，或腾讯官方 CLI `@tencent-ai/codebuddy-code` |
| 模型 API | 任意兼容 Chat Completions 和工具调用的服务，填 API 地址、模型名和 key |

- 在页面的「接入 AI」里选择并点「测试并保存」：先发一次真实对话，成功才生效，失败不覆盖当前配置。选了哪个就用哪个，不会悄悄换成别家。
- 订阅直接用你本机已登录的 CLI，产品不读、不复制登录文件；产品不附赠订阅或额度。
- 换了大脑，受控工具、校验和合规规则都是同一套。不接 AI 也能用盯盘、情绪读数、明日验证对账、涨停样本和交易日志。

各家的连接步骤、工具权限见[接入 AI](docs/ai-access.md)和[模型接入指南](docs/model-access.md)；在 Claude Code、Codex、Cursor 里通过 MCP 调用见 [docs/mcp.md](docs/mcp.md)。

## 安全与隐私

- 交易日志、持仓和自选只存在本机。自己的成交、持仓、成本和盈亏**不发给 AI**。例外是你主动选的：自选和持仓的「从截图或表格识别」会把选中的文件发给当前 AI；你在对话里自己写出来的内容也会发给所选模型。
- 原始研报文件只保存在本机；模型只接收服务端检索命中的正文片段，引用会被机器校验。
- 后端默认 provider 的 key 只走环境变量，不写入产品配置或仓库。
- 浏览器里填写的 API key 只保存在当前浏览器 `localStorage`，仅在调用时经本机后端转给所选模型服务商。
- 研究阶段没有网络，只能用 5 个受控工具；本机 API 默认只绑定 `127.0.0.1`。远程和局域网访问要凭访问口令，远程只用 https。
- AI 读取公开网页时可能经第三方 Jina Reader 转发，目标网址会发给该服务。每天查一次 GitHub 新版本，只带版本号，设 `VRA_UPDATE_CHECK=0` 完全不联网。

完整清单（原始数据保留期限、隐私模式、防篡改核对、SEC 联系方式等）见[安全与隐私](docs/security-privacy.md)。

## 当前边界

盘中快照需要服务在对应时点运行。行情源缺数、榜单未披露的持仓和无法还原的历史数据会标记为缺失。远程访问模式支持 macOS 和 Linux。

## 免责声明

本工具用于数据整理、研究和历史复核，只产出研究数据、分析框架、待验证条件与裁决点，不提供投资决策、买卖建议或仓位指令。AI 解读不荐股，不给目标价，也不给买卖时机。
「交易模式」里的战法、仓位、名额和风控是使用者自己配置的规则；回测统计、模拟账本和次日计划都是程序按这些规则算出来的：模拟账本是虚拟账户，不是真实持仓；次日计划是「按规则会怎么做」的清单，不是投资建议。
情绪分档和周期是分析框架，不是客观事实；涨停样本是市场现象统计，不是策略回测。公开数据、程序计算、个人记录与 AI 解读都可能出错，
引用存在不代表推论正确，历史统计不代表未来收益。投资有风险，使用者应自行核实并承担决策责任，同时遵守各数据源的使用条款。

## 许可与来源

Apache-2.0，详见 [LICENSE](LICENSE)。短线王（Askill）基于 Simon 林的 [Vibe AStock](https://github.com/simonlin1212/vibe-astock) v2.1.6 开发，上游版本沿革见[更新日志](CHANGELOG.md)。v2.0.0 起的底座来自同一作者的 [Vibe Research](https://github.com/simonlin1212/Vibe-Research)（MIT），原许可声明见 [NOTICE](NOTICE)。

**上游作者：** Simon 林 · X [@linsizhen](https://x.com/linsizhen) · 邮箱：[simonlin0423@gmail.com](mailto:simonlin0423@gmail.com)

## 文档

| 想看 | 去读 |
|---|---|
| 功能说明 | [功能总览](docs/features/README.md) |
| 安装细节、免安装包 | [docs/install.md](docs/install.md) |
| 接入 AI | [docs/ai-access.md](docs/ai-access.md)、[docs/model-access.md](docs/model-access.md) |
| 远程与局域网访问 | [docs/remote-access.md](docs/remote-access.md) |
| 从 v1.x 升级 | [docs/upgrade-from-v1.md](docs/upgrade-from-v1.md) |
| MCP 调用 | [docs/mcp.md](docs/mcp.md) |
| 安全与隐私 | [docs/security-privacy.md](docs/security-privacy.md) |
| 开发、架构与命令行研究 | [docs/development.md](docs/development.md)、[AGENTS.md](AGENTS.md) |
| 数据端点目录 | [datasources/CATALOG.md](datasources/CATALOG.md) |
| 更新日志 | [CHANGELOG.md](CHANGELOG.md) |

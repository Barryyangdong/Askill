# 在 WorkBuddy 中启动短线王

这份 Skill 使用本机的完整工作台。先读同目录的 `workspace.json` 获取配套工作台的版本和归档文件名。以下步骤由 WorkBuddy 执行，路径和端口从用户机器发现。

## 准备运行环境

按[完整包的标准部署说明](full-package-deployment.md)准备运行时。优先复用可用的 Node.js ≥22.18 和 Python ≥3.11；分别运行 `node --version`、`node -p process.features.typescript`、`python --version`，确认 Node 支持 TypeScript。只有从 Git 获取源码时才需要 Git。

缺少运行时时，从 nodejs.org、python.org 或 git-scm.com 安装对应发行版。Windows 可用 winget 核对官方包，macOS/Linux 可沿用用户的版本管理器。记录经过验证的可执行文件绝对路径，把对应目录加入本次部署进程的 PATH，供校验器、安装器、启动器及其子进程使用。保留系统默认版本。需要用户在系统界面确认时，确认后继续执行。

## 定位本版工作台

1. 从当前工作目录或本机已运行实例定位项目。若已有安装，先运行下面的命令，返回 `verified: true` 后复用输出的 `repo`。

   ```text
   python "<Skill目录>/scripts/resolve-workspace.py" --repo "<已有项目目录>"
   ```

   安装目录自带清单时核对本地完整发行版。Git 检出使用 Skill 附带的公开源码清单逐文件核对，结果中的 `verified_files: git-workspace` 表示已验证公开工作台。该版本提供人物方法、来源链接，以及精简的成交、持仓表和成交日前后的发言摘录；原帖全文、图片、OCR 和逐字问答留在本地完整资料包。使用含这些资料的开发目录时，可在下一步传入配套 ZIP 校验。

2. 首次使用或已有版本不匹配时，先找用户指定的完整 ZIP，再检查当前工作目录、其 `delivery` 子目录和用户的下载目录。工作目录为源码仓库时，可检查它的 `assets/askill/Askill-WorkBuddy.zip` 及上一级的 `delivery`。用户重命名过文件也可按路径使用。

   已经有项目目录时，给校验器同时传入完整包和项目目录：

   ```text
   python "<Skill目录>/scripts/resolve-workspace.py" --archive "<完整ZIP路径>" --repo "<已有项目目录>"
   ```

   全新安装时，选一个尚不存在的目录，执行：

   ```text
   python "<Skill目录>/scripts/resolve-workspace.py" --archive "<完整ZIP路径>" --destination "<新项目目录>"
   ```

3. 本机没有可用安装或完整包时，选一个尚不存在的目录，执行：

   ```text
   python "<Skill目录>/scripts/resolve-workspace.py" --clone --destination "<新项目目录>"
   ```

   它只下载这份 Skill 对应的那一个版本（体积小），先连 GitHub；git 设的本机代理没在运行时绕开它直连；还不行就走国内镜像。不论从哪里下，都要落在 Skill 记录的版本上、逐个文件和 Skill 附带的清单一致才保留，否则删掉下载的目录。返回 `verified: true` 后使用输出的 `repo`，`source` 说明实际从哪里下的。不要自己改用其他镜像或下载站。
4. 第 1 步返回 `outdated: true` 表示已有的是较早的正式版本：照常复用，下面启动流程里的一键更新会把它升到最新。
5. 校验失败时保留既有目录和改动，新安装使用相邻的新目录。这台电脑有旧版（目录常叫 `vibe-astock`，或 5940 上跑着别的项目）时，按[完整包部署说明](full-package-deployment.md)的「从旧版换过来」：征得用户同意后正常退出旧实例、备份，把旧 `.local` 整份复制到新目录，不只靠本次启动的 `VRA_DATA_ROOT`（下次启动不会带上）。随后核对新服务的项目、数据根和原有自选、笔记及任务。
6. 校验或下载报 git 代理没在运行（`git uses the proxy … but nothing is running there`），说明绕开代理直连、国内镜像和 GitHub 官方接口都没走通：把代理地址告诉用户，请他打开代理软件后重试；用户明确不再用这个代理时才删除对应设置。

## 安装与体检

在校验器返回的 `repo` 路径执行。已有部署在 Windows 用 `scripts/doctor.ps1`、macOS/Linux 用 `scripts/doctor` 体检，按实际缺项修复，保留原有 `.local` 和虚拟环境。首次安装在 Windows 运行 `scripts\setup-windows.cmd`，在 macOS/Linux 运行 `scripts/setup`，确认退出码成功后继续。依照下面的启动流程核对实例和连接。在本机部署期间，用户的数据目录保存在本机。

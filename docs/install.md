# 安装与启动

[返回 README](../README.md)

## 环境要求

| 项目 | 要求 |
|---|---|
| 操作系统 | Windows 11、macOS 或 Linux；Windows 原生运行，不要求 WSL |
| Node.js | ≥ 22.18，推荐 24 LTS |
| Python | ≥ 3.11，推荐并已验证 3.12 |
| Git | 用于克隆和更新代码 |
| AI | 见[接入 AI](ai-access.md)；setup 不会安装 Claude Code、Codex 或 WorkBuddy |

> Node 必须是启用了 TypeScript 支持的构建（nodejs.org 官方安装包、nvm / fnm / Volta 装的都是）：`node -p process.features.typescript` 应输出 `strip` 或 `transform`。部分 Linux 发行版仓库打包的 Node 编译时关闭了这一项，启动或跑测试会报 `ERR_UNKNOWN_FILE_EXTENSION ".ts"` / `ERR_NO_TYPESCRIPT`，请换官方构建。`npm test` 前会先做这项检查并给出同样的提示。

## 安装并启动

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

- setup（`scripts/setup` 或 `scripts\setup-windows.cmd`）会创建 `.venv`、安装 Node / Python 依赖、初始化私有数据目录并运行体检。
- start（`scripts/start` 或 `scripts\start.cmd`）会检查安装状态和端口，同时启动本机 API 与页面，两边都可用后打开 [http://127.0.0.1:5940](http://127.0.0.1:5940)；不需要开两个终端，按 Ctrl+C 同时关闭。
- 端口和 Vibe Research（5930）错开，两个可以同时开，接入 AI 的设置、对话记录和登录状态也不会两边混用。环境变量沿用 Vibe Research 的 `VRA_` 前缀：在系统里全局设过 `VRA_DATA_ROOT` 的话两个产品会用同一个数据目录，只在单条命令前设置就不会。
- 端口：页面默认 5940、本机 API 默认 8770。默认端口被别的程序占用、或被系统保留（Windows 上 Hyper-V / WSL 常整段预留端口）时，会自动换一个空闲端口并在终端说明，浏览器打开的就是实际地址；已经开着一个 短线王 时，会提示直接打开它。
  - 换了端口后，「接入 AI」里的模型 API 设置和对话记录要在新地址重新设置：它们存在浏览器里，按地址分开。同样的占用情况每次换到同一个端口；默认端口空出来后重启，就回到原来的地址和设置。
  - 想固定端口：`scripts/start --port 6940 --api-port 9770`（Windows：`scripts\start.cmd -Port 6940 -ApiPort 9770`），或设环境变量 `VRA_UI_PORT` / `VRA_API_PORT`。自己指定的端口不能用时直接报错，不会擅自换。
- macOS / Linux 不想自动打开浏览器时，运行 `scripts/start --no-open`。
- Vite 只在本机代理 `/api/*`，并在服务端补上鉴权信息。若设置了 `VRA_DATA_ROOT`，两个进程必须使用同一个值。
- 盯盘的自动刷新、收盘取数和盘中快照都要程序开着；电脑关机或程序没开时不会运行，盘中快照过了时点补不回来。

部署、接口与维护说明见 [AGENTS.md](../AGENTS.md)；`desktop/` 是浏览器前端目录，不是桌面客户端。

## 源码版本

本版短线王从本仓库 **main** 分支安装。历史 Vibe AStock 安装包运行上游版本。仓库内的便携打包脚本面向 Windows x64 和 macOS 14 及以上。

## 免安装包

打 `v*` 版本标签时，CI 在 Windows x64、macOS Apple 芯片和 macOS Intel 上各构建一份免安装包（自带 Node 和 Python 运行时，不需要另装），附在同名 GitHub Release 上（要先建好该 Release）。macOS 包要求 macOS 14 及以上。

- 解压到一个新文件夹，双击里面的启动文件；会开一个终端窗口，浏览器打开 http://127.0.0.1:5940，关掉那个窗口就退出。
- 数据放在这个文件夹的 `.local` 里。升级时把旧文件夹的 `.local` 整个复制到新版本的文件夹。
- 包没有代码签名，第一次运行被系统拦下时的处理方法写在包里的 `README-portable.txt`。
- 也可以在目标平台上自己构建：`node scripts/portable/build.mts`，输出到 `dist/portable/`。依赖里有按平台区分的二进制，不能交叉构建。

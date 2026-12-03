# Install and start

[Back to README](../README_en.md)

## Requirements

| Item | Requirement |
|---|---|
| Operating system | Windows 11, macOS, or Linux; Windows runs natively and does not require WSL |
| Node.js | ≥ 22.18; Node 24 LTS recommended |
| Python | ≥ 3.11; Python 3.12 recommended and currently verified |
| Git | To clone and update the code |
| AI | See [Connecting an AI](ai-access_en.md); setup does not install Claude Code, Codex, or WorkBuddy |

> Node must be a build with TypeScript support enabled (the official nodejs.org installers and anything installed via nvm / fnm / Volta are): `node -p process.features.typescript` should print `strip` or `transform`. Some Linux distribution packages ship Node compiled without it; starting the app or running tests then fails with `ERR_UNKNOWN_FILE_EXTENSION ".ts"` / `ERR_NO_TYPESCRIPT` — switch to an official build. `npm test` runs this check first and prints the same guidance.

## Install and start

Windows (PowerShell or Command Prompt):

```bat
git clone https://github.com/Barryyangdong/Askill.git Askill
cd Askill
scripts\setup-windows.cmd
scripts\start.cmd
```

macOS / Linux:

```bash
git clone https://github.com/Barryyangdong/Askill.git Askill
cd Askill
scripts/setup
scripts/start
```

- Setup (`scripts/setup` or `scripts\setup-windows.cmd`) creates `.venv`, installs Node / Python dependencies, initializes the private data directory, and runs diagnostics.
- Start (`scripts/start` or `scripts\start.cmd`) checks the installation and ports, starts the local API and the UI together, and opens [http://127.0.0.1:5940](http://127.0.0.1:5940) once both are healthy. No second terminal is needed; Ctrl+C stops both.
- The ports differ from Vibe Research (5930), so both can run at once, and AI settings, chat history, and sign-in state are not shared between them. Environment variables keep Vibe Research's `VRA_` prefix: if you set `VRA_DATA_ROOT` system-wide, both products use the same data directory, so set it only in front of a single command.
- Ports: the UI defaults to 5940 and the local API to 8770. If a default port is taken by another program or reserved by the system (on Windows, Hyper-V / WSL often reserve whole port ranges), start switches to a free port, says so in the terminal, and opens the actual address. If a Askill is already running, it tells you to open that one instead.
  - After a switch, the model API settings and chat history under **Connect AI** need to be set up again at the new address: they live in the browser and are kept per address. The same port conflict always leads to the same replacement port, and once the default port is free again, a restart brings back the original address and settings.
  - To pin the ports: `scripts/start --port 6940 --api-port 9770` (Windows: `scripts\start.cmd -Port 6940 -ApiPort 9770`), or set `VRA_UI_PORT` / `VRA_API_PORT`. A port you choose yourself is never swapped: if it is unavailable, start stops with an error.
- On macOS / Linux, use `scripts/start --no-open` to skip opening the browser automatically.
- Vite proxies `/api/*` locally and adds authentication on the server side. If `VRA_DATA_ROOT` is set, both processes must use the same value.
- Watch's auto-refresh, the close fetch, and the intraday snapshots all need the app running; nothing runs while the computer is off or the app is closed, and a missed intraday snapshot cannot be filled in later.

Deployment, interface, and maintenance notes are in [AGENTS.md](../AGENTS.md) (Chinese). `desktop/` contains the browser frontend, not a desktop client.

## Source distribution

Use the **main** branch for this edition of Askill. Older Vibe AStock installers run the upstream product. The portable build scripts target Windows x64 and macOS 14 or later.

## Portable package

When a `v*` version tag is pushed, CI builds a portable package for Windows x64, macOS on Apple silicon, and macOS on Intel (with its own Node and Python runtimes, nothing else to install) and attaches it to the GitHub Release of the same name (the Release must exist first). The macOS packages require macOS 14 or later.

- Unzip into a new folder and double-click the start file inside. A terminal window opens and your browser goes to http://127.0.0.1:5940; close that window to quit.
- Data lives in the folder's `.local`. To upgrade, copy the old folder's whole `.local` into the new version's folder.
- The packages are not code-signed. What to do when the system blocks the first run is in `README-portable.txt` inside the package.
- You can also build one on the target platform: `node scripts/portable/build.mts`, output in `dist/portable/`. Some dependencies ship per-platform binaries, so cross-building does not work.

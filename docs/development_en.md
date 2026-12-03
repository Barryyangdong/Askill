# Development and tests

[Back to README](../README_en.md) · Validation layers and live checks (Chinese): [development-validation.md](development-validation.md)

## How it works

```text
Local browser workbench
Home · watch · sentiment review · trade journal · daily review · industry news · industry research · company deep dive · backtesting · document library
        │
        ▼
Research layer
193 data endpoints · short-term readings and scoring · six-stage research workflow · calc · validator · report archive
        │
        ▼
Local Agent Runtime and Model Provider
Route by the selected source (alternative paths, not a chain, no fallback)
├─ Claude subscription → local Claude Code CLI
├─ Codex subscription → local Codex CLI (the user's own ChatGPT login)
├─ WorkBuddy / CodeBuddy → local CodeBuddy Code CLI
└─ Model API → Chat Completions (the product runs the tool loop locally)
```

The project enforces its rules at three levels, not just in prompts:

<table>
<thead>
<tr><th nowrap>Layer</th><th>Components</th><th>Purpose</th></tr>
</thead>
<tbody>
<tr><td nowrap>Instruction</td><td><code>methodology/constitution.md</code> (research constitution) + <code>.agents/skills/</code> + <code>calc/SPEC.md</code></td><td>Defines financial research discipline, procedures, and the calculation function contract, identically for every AI source</td></tr>
<tr><td nowrap>Execution</td><td>Controlled-tool whitelist + completion check</td><td>Research stages expose only five controlled tools, with every built-in tool of the subscription CLIs disabled; missing or invalid outputs are sent back to be fixed</td></tr>
<tr><td nowrap>Orchestration</td><td>orchestrator + validator + calc + gate</td><td>Enforces stages, citations, deterministic calculations, and compliance; every number and evidence ID in the AI review and weekly review is checked by the app</td></tr>
</tbody>
</table>

The Codex Harness is no longer bundled as of v2.0.0: the three subscriptions call the official CLIs on the user's machine,
model APIs go straight to Chat Completions, and the product implements the execution and orchestration layers itself.

## Project structure

| Path | Purpose |
|---|---|
| `desktop/` | React + Vite local browser UI |
| `orchestrator/` | Agent orchestration, validators, API, MCP, chat, document library, and report archive |
| `orchestrator/src/finance/shortline/` | Short-term readings, Watch, AI review and weekly review, next-day checks, limit-up samples, structural shifts, import from the old version |
| `orchestrator/src/finance/journal/` | Trade journal: rounds, sentiment and board position, risk and discipline, review, playbook cards |
| `backtest/` | Deterministic backtest engine and tool entry point |
| `calc/` | Deterministic calculation library |
| `datasources/` | Endpoint registry, catalog, and health checks |
| `.agents/skills/` | Financial research procedures and data tools |
| `providers/` | Provider templates with no secrets |
| `methodology/` | Research constitution (`constitution.md`), the top-level discipline for research threads |
| `AGENTS.md` | Deployment, interface, and maintenance notes |
| `scripts/` | Setup, start, initialisation, and diagnostics |
| `.local/` | Private user data, configuration, reports, trades, access token, and run artifacts; gitignored |

The parts shared with Vibe Research keep its layout so its fixes can be merged later; the product name, repository, and ports live in `orchestrator/src/brand.ts` and `desktop/src/verticals/finance/lib/brand.ts`.

## Run one research job from the command line

Windows PowerShell:

```powershell
node orchestrator/src/run.ts `
  --symbol 300308 `
  --market SZ `
  --provider cli-claude `
  --python "$PWD\.venv\Scripts\python.exe"
```

macOS / Linux:

```bash
node orchestrator/src/run.ts \
  --symbol 300308 \
  --market SZ \
  --provider cli-claude \
  --python "$(pwd)/.venv/bin/python" < /dev/null
```

`--provider` picks the AI for the run: `cli-claude` / `cli-codex` / `cli-codebuddy` use a locally signed-in
subscription, and a template id such as `deepseek` uses a model API (the key comes from the environment variable the
template declares, such as `DEEPSEEK_API_KEY`). Without it, the backend default applies (`provider.profile` in
`.local/config.json` or the `VRA_PROVIDER` environment variable); if neither is set, the run fails instead of picking
one for you.

On every platform and with every AI source, the research thread has no shell, no network, and no workspace write
permission; it can only read sanitized run files, call deterministic calculations, and write the current stage
through controlled tools.

A full run depends on data scope, model response times, and validation retries; it can take tens of minutes or longer, with no fixed duration guaranteed. Progress remains visible, and results are written to
`.local/runs/<run-id>/`. Exit codes: `0` complete, `2` incomplete/stale, and `3` failed.

For Hong Kong or US companies, use `--symbol 00700 --market HK` or `--symbol AAPL --market US`; `--market` is required for both.

## Research run artifacts

- `report.md`: the final research report.
- `evidence.json`: evidence used in the run, including source, date, and raw reference.
- `calculations.json`: deterministic inputs, functions, and calculation DAGs.
- `conflicts.json`: disagreements between sources, without silent resolution.
- `manifest.json`: the AI source used and its execution guarantees, model, version, stages, status, recalled documents, and run metadata.
- `viewer.html`: a browser-readable evidence and report viewer.

## Regression checks

```bash
npm run typecheck --prefix orchestrator
npm test --prefix orchestrator

npm run typecheck --prefix desktop
npm test --prefix desktop
npm run build --prefix desktop

.venv/bin/python -m pytest calc/tests -q
.venv/bin/python -m pytest backtest/tests -q
.venv/bin/python -m pytest .agents/skills/data-access/scripts/tests -q
```

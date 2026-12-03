# Connecting an AI

[Back to README](../README_en.md) · Full guide (Chinese): [model-access.md](model-access.md)

| AI | What you need |
|---|---|
| Claude Code subscription | Claude Code installed locally and signed in with a claude.ai subscription |
| Codex subscription | OpenAI's official Codex CLI (0.160.0 or later) installed locally and signed in with a ChatGPT account via `codex login` |
| WorkBuddy / CodeBuddy | A locally installed, signed-in WorkBuddy desktop app (which bundles CodeBuddy Code), or Tencent's official CLI `@tencent-ai/codebuddy-code` |
| Model API | Any Chat Completions–compatible service (DeepSeek, Qwen, Zhipu GLM, Kimi, MiMo, OpenAI, and others): enter the API base URL, model name, and key |

- On first launch the home page shows a setup dialog: a signed-in subscription can be tested and saved in one click, and **Other connection methods** opens Settings for API configuration. You can dismiss the dialog and browse first.
- Subscriptions use the CLI you have already signed in to on your machine; no key needs to be entered in the page, and the product never reads or copies login files.
- **Test and save** first runs a real conversation and only takes effect if it succeeds; a failure does not overwrite the active configuration.
- The selected source is the one used: an unmet prerequisite fails with an error instead of silently switching to another source.
- A model API must support Chat Completions and tool calling (function calling).
- No subscription or quota is included; the corresponding service must be available to you.
- Much of it works without AI: Watch, the sentiment readings, scoring next-day checks, limit-up samples, and the trade journal are all computed by the app; the AI review, AI weekly review, chat, company research, bull/bear debate, and backtesting need an AI connected first.

**How to connect each one:**

- **Codex**: run `npm install -g @openai/codex`, then `codex login` in a terminal to sign in with your ChatGPT account. Return to **Connect AI**, click **Recheck**, and click **Test and save** once it shows as available. A Codex CLI signed in with an API key is not accepted, so a subscription cannot silently turn into pay-as-you-go billing.
- **Claude Code**: once signed in with a claude.ai subscription, Settings detects it automatically. API-key, Bedrock, and Vertex logins do not count as a subscription.
- **WorkBuddy / CodeBuddy**: an installed, signed-in WorkBuddy desktop app is detected directly, with no second installation or login. On Windows, an install on another drive or in a custom folder is also found through the installed-programs registry or a running WorkBuddy. Without the desktop app, run `npm install -g @tencent-ai/codebuddy-code`, then run `codebuddy` once to sign in. If WorkBuddy still is not found (the card shows "not installed"), open WorkBuddy and click **Recheck**, or enter its installation folder on the WorkBuddy card, or set `CODEBUDDY_BIN` before starting.
- **Model API**: open **Connect AI → API access**, choose a provider, enter the API base URL, model name, and key, then click **Test and save**.

If the local status is unclear, run `scripts/doctor` (or `scripts\doctor.ps1` on Windows) for an actionable diagnosis.

## Connection details and tool permissions

- Each research stage is a separate session with access only to five controlled Askill tools (list files, read files, deterministic calculation, write the stage output, write the report); every built-in tool of the subscription CLIs is disabled. The product runs the completion check, identically for all four AI sources.
- Chat, research, debate, and backtesting in the interface all let the AI use the web and the product's tools. API callers can still send `executionMode: "direct"` for a single answer without tools; company research, bull/bear debate, and Agent-guided backtesting then fail with an error instead of silently degrading.
- Each subscription accepts only its own subscription login (Codex accepts only a ChatGPT login; Claude accepts only a claude.ai subscription login). API-key environment variables from your shell are not passed to the CLI, so billing cannot silently switch. Research exposes only the controlled product tools; user settings and automatic memory remain off.
- Exception: Codex reads your own global `$CODEX_HOME/AGENTS.md` (no flag can turn it off). The product sends its own instructions at a higher priority, but settings such as a name or tone in that file can still apply. The product does not load your `config.toml`.
- If WorkBuddy bundles an older CLI without a no-session-persistence flag, the entire answer runs under a disposable temporary home that is deleted afterward.
- Each subscription chat starts the corresponding local CLI; response times are not guaranteed.
- In API mode, the key persists in the current browser profile's local `localStorage` so it does not need to be entered again. It is not an OS keychain and encryption is not guaranteed, so use it only on a trusted personal computer and clear it after use on a shared machine. It is sent to the local backend per request and is not written to the repository, backend configuration, run ledger, or logs.
- Built-in provider templates: OpenAI, DeepSeek, Qwen, Zhipu GLM, Kimi, and MiMo point to each vendor's official Chat Completions endpoint, plus an untested `selfhosted` placeholder. As of October 11, 2026, none of these templates has been run through the compatibility matrix with a real key, so the interface marks them as "template, untested". Untested templates still work: structured-output requirements go into the prompt, and the product still validates every artifact itself. Only templates tested with a real key are marked "tested".
- If asked to reconnect, follow the specific error shown (not signed in, login expired, or the connection test failed); not every connection failure means the subscription has expired.

See [docs/model-access.md](model-access.md) and [providers/README.md](../providers/README.md).


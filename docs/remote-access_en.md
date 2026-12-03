# Remote and LAN access

[Back to README](../README_en.md)

On a macOS / Linux cloud computer:

```bash
scripts/setup
scripts/start --remote --no-open --public-url https://<public address the platform assigns to the UI port (default 5940)>
```

Once started, the terminal prints a link carrying an access token (`https://…/?access=…`); open it in a browser to use the workbench. For the next 30 days, opening the public address directly is enough. No SSH is needed, and nothing connects back to your own computer. For running in the background, rotating the token, and other details, see [AGENTS.md](../AGENTS.md) §3 (Chinese).

- Every request for pages, static assets, and the API must pass the access token first; the local API still listens only on loopback.
- **Use an https public address only**; otherwise API keys entered in the page travel in plaintext. The page must be served from the root address, not a subpath.
- Anyone with the link can use everything on that computer, including your trade journal and holdings, so keep it to yourself; the startup log also contains the access token.
- A cloud computer usually has none of your subscription logins, so connect a model API in the page.
- In remote mode the UI port is never switched automatically, because the platform maps a fixed port: if 5940 is taken, stop whatever holds it, or use `--port` to pick a port the platform exposes.
- A cloud computer that stays on is a good fit for the close fetch and intraday snapshots, which then never miss a day because your own computer was off.

## LAN access

Optional and off by default. From the repository root, run `VRA_LAN=1 bash scripts/start`;
in Windows PowerShell, set `$env:VRA_LAN="1"` and run `scripts/start.ps1`. Only the UI is exposed; the backend stays on loopback.
With the backend already running, `VRA_LAN=1 npm run dev --prefix desktop` also starts the UI.
**Trusted LANs only**: this shares a single-user workspace, not separate accounts. Anyone who can reach the port can operate it.
HTTP is unencrypted; API keys, research data, and your trades may travel in plaintext. Never expose this port publicly or on an untrusted network.
The proxy checks the browser origin before normalizing it. Remote model endpoints still require HTTPS; loopback HTTP is supported.
See [model access and LAN boundaries](model-access.md#5-自托管模型局域网与远程访问) (Chinese).

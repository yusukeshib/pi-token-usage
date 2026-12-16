# pi-token-usage

A [pi](https://github.com/earendil-works/pi) extension that shows the
**subscription plan usage** of the active provider: how much of each
rate-limit window you have used and when it resets. It reports plan limits in
percent, not token counts.

```
[5h] 12% (14:59) · [7d] 3% (Sat 17:59)
```

| Provider | Plan | Source |
| --- | --- | --- |
| `anthropic`, `anthropic-*` | Claude Pro / Max (OAuth sign-in) | `https://api.anthropic.com/api/oauth/usage`, the endpoint Claude Code's `/usage` reads |
| `openai-codex`, `openai-codex-*` | ChatGPT plans (Codex sign-in) | `https://chatgpt.com/backend-api/wham/usage`, the endpoint the Codex CLI's `/status` reads |

Both endpoints are **undocumented** and may change without notice. A provider
signed in with an API key shows `API key (pay-per-use)`; other providers show
nothing.

## Install

```sh
pi install npm:@yusukeshib/pi-token-usage
```

## What it adds

- **Footer status.** Every 15 seconds, and whenever the model changes, the
  footer shows each window of the current provider: `[5h]`, `[7d]`, or a
  model- or feature-scoped window such as `[7d Opus]` once it is in use. `⚠`
  marks a window near or at its limit. Claude accounts with extra usage
  enabled show `extra on`; accounts without plan limits that bill extra usage
  show `pay-per-use $…`. When a poll fails, the last good value stays with
  `(stale: …)`.
- **`token_usage` tool.** Agents can read the same data as plain text, for the
  current provider or any other one:

  ```
  anthropic (as of 2026-12-16T12:24:04.754Z):
  - 5-hour session: 2% used, resets 2026-12-16T16:59:59.820Z
  - weekly, all models: 1% used, resets 2026-12-19T21:59:59.820Z
  Extra usage is disabled: requests stop at a limit until it resets.
  ```

## Caching

Responses are cached per provider in
`~/.pi/agent/cache/pi-token-usage/<provider>.json` (usage only, never the
token), so several pi sessions on one host share one request per interval.

## Development

```sh
npm install
npm run check   # tsc --noEmit && bun test
```

## License

MIT

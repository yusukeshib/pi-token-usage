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

- **Footer status.** The footer shows each window of the current provider: `[5h]`, `[7d]`, or a
  model- or feature-scoped window such as `[7d Opus]` once it is in use. `⚠`
  marks a window near or at its limit. Claude accounts with extra usage
  enabled show `extra on`; accounts without plan limits that bill extra usage
  show `pay-per-use $…`. When a poll fails, the last good value stays with
  `(stale: …)`. It updates when the model changes and re-reads the shared
  cache every 15 seconds; that does not send requests (see below).
- **`token_usage` tool.** Agents can read the same data as plain text, for the
  current provider or any other one:

  ```
  anthropic (as of 2026-12-16T12:24:04.754Z):
  - 5-hour session: 2% used, resets 2026-12-16T16:59:59.820Z
  - weekly, all models: 1% used, resets 2026-12-19T21:59:59.820Z
  Extra usage is disabled: requests stop at a limit until it resets.
  this pi session has cost $3.20 so far ($1.10 own, $2.10 by subagents it started).
  The current context 212K tokens (21% of 1000K).
  ```

- **Notes to the agent.** The agent is told, as a hidden `[usage: ...]`
  message, when the context passes 200K tokens and every 100K after that, so
  it can compact at a good point. After compaction the level drops and later
  steps are noted again. The note also carries each plan window of the
  current provider (percent used and reset time) and the session cost, for
  example

  ```
  [usage: context 212K tokens (21% of 1000K); passed 200K; anthropic 5-hour session: 21% used, resets 2026-12-16T17:00:00.000Z; this pi session has cost $3.20 so far]
  ```

  Set `tokenUsage.compactAt` to have the first note earlier or later and have
  it tell the agent to compact at the next natural boundary:

  ```json
  { "tokenUsage": { "compactAt": 150000 } }
  ```

  It is read when a session starts, from the nearest `.pi/settings.json` in the
  working directory or a directory above it that has it, else from
  `~/.pi/agent/settings.json`. So one file in a workspace directory reaches
  every agent started anywhere below it. Notes still follow at every full 100K.
  Only this number is read there, also in a project pi does not trust.

  Plan usage and cost never trigger a note themselves. The session cost
  counts the session's own model calls and the usage entries of kind
  `subagent` that babysit records for agents the session started.

  A note goes out as steering when a tool call starts, since a model
  call follows anyway; a note that comes while the agent is idle or about to
  finish waits for the next run instead of starting a turn of its own.

## Requests and caching

The usage endpoints are rate-limited, so the extension asks each provider at
most **once every 10 minutes per host**. The footer and the tool read the
response from `~/.pi/agent/cache/pi-token-usage/<provider>.json` (usage only,
never the token), which every pi session on the host shares, together with
the time of the next request. A session claims a request in that file before
sending it, so other sessions do not send one at the same time.

After a failed request the wait doubles (10, 20, 40, then 60 minutes at
most), or is longer if the response has a `Retry-After` header. Until a
request succeeds again, the last good values stay, marked as stale.

## Development

```sh
npm install
npm run check   # tsc --noEmit && bun test
```

## License

MIT

# agent_humanoide

POC Mac app for live, LLM-driven screen-share demos. A presenter writes Markdown runbooks; the app spawns Claude Code or Cursor CLI with an embedded MCP server to drive an embedded terminal or browser surface with human-paced actions and on-screen narration.

See `docs/superpowers/specs/2026-05-11-agent-humanoide-design.md` for the design, and `docs/superpowers/plans/2026-05-11-agent-humanoide-poc.md` for the implementation plan.

## Requirements

- macOS, Node 20+, pnpm
- `claude` (Claude Code) installed and authenticated, OR `cursor-agent` (Cursor CLI)

## Setup

```bash
pnpm install
cp .env.example .env   # optional — pick LLM_PROVIDER and RUNBOOKS_DIR
```

## Run (dev)

```bash
pnpm dev
```

Two windows open:

- **Controller** — top bar (demo picker, transport, state pill) + chat panel + event log. Put on your second monitor.
- **Viewport** — full-bleed terminal or browser surface with a narration caption. This is the window you share in Zoom/Meet.

## Writing runbooks

Drop `.md` files into `./runbooks/` (or wherever `RUNBOOKS_DIR` points). Each runbook has YAML frontmatter and a body sectioned by `## Step N — title` headings.

```markdown
---
id: my-demo
title: My Feature Walkthrough
surface: browser            # 'browser' or 'terminal'
start_url: https://...      # browser surface only
variables:
  email: "user@example.com"
duration: "~2 min"
---

## Step 1 — Land on the page
Make sure the homepage is loaded. Point out the call-to-action.

​```say
Welcome — today I'll walk through the signup flow.
​```

## Step 2 — Fill the form
Type `{{email}}` into the email field, slowly.

​```say
Watch how it fills out character by character.
​```
```

- Fenced code blocks tagged ` ```say ` are **verbatim narration** — the agent speaks them exactly via `narrate_verbatim`.
- Variable substitution (`{{name}}`) works in both instruction text and `say` blocks.
- The body text is **instructions to the agent**, not literal narration — the agent paraphrases.

See `runbooks/example-auth-flow.md` for a working example.

By default the `runbooks/` directory is gitignored; the `example-*.md` files are an exception, so checked-in examples remain shareable. Your own demo runbooks stay local.

## Tests

```bash
pnpm test          # vitest run (50+ tests)
pnpm typecheck     # both tsconfigs
pnpm build         # full electron-vite build
```

## Architecture in 30 seconds

- **Main process** hosts: `TerminalController` (node-pty), `BrowserController` (Chromium `BrowserView` driven via CDP), `Performer` (paces typing + cursor tween + abort), `DemoStateMachine` (idle/starting/running/paused/stopped/done/errored), `ToolRegistry` (MCP tool list), and an `AgentCli` wrapper that spawns `claude` or `cursor-agent` in stream-json mode.
- **Two renderers**: Controller (chat + transport) and Viewport (full-bleed surface + narration caption). IPC carries a `target: 'controller' | 'viewport'` discriminator.
- **CLI integration**: a tiny `mcp-stdio-runner.js` subprocess bridges the LLM CLI's MCP stdio interface to a Unix socket served by the main process — where the in-app `ToolRegistry` runs.

## Scope

This is a POC. Out of scope: voice (TTS/STT), single-window fallback, recording/replay, native Mac app control beyond browser/terminal, code-signing, multi-demo concurrency.

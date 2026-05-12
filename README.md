# agent_humanoide

POC Mac app for live, LLM-driven screen-share demos. A presenter writes Markdown runbooks; the app spawns Claude Code or Cursor CLI with an embedded MCP server to drive an embedded terminal or browser surface with human-paced actions and on-screen narration.

See `docs/superpowers/specs/2026-05-11-agent-humanoide-design.md` for the design, and `docs/superpowers/plans/2026-05-11-agent-humanoide-poc.md` for the implementation plan.

## Requirements

- macOS, Node 20+, pnpm
- `claude` (Claude Code) installed and authenticated
- `bash` and `curl` (used by the per-session tool wrapper)

## Setup

```bash
pnpm install
cp .env.example .env   # optional — set RUNBOOKS_DIR
pnpm setup-voice    # downloads the default TTS voice (~110MB) to resources/voices/
```

## Run (dev)

```bash
pnpm dev
```

Optional environment flags:

- `RUNBOOKS_DIR=/path/to/runbooks` — override the runbook directory.
- `HUMANOIDE_AUTOSTART=1` — automatically run the first runbook on launch (skips the ▶ Start click).
- `HUMANOIDE_AUTOSTART=<runbook-id>` — autostart a specific runbook by id.
- `HUMANOIDE_TTS_DISABLED=1` — skip TTS init; narration is text-only (today's behavior).
- `HUMANOIDE_TTS_VOICE=/abs/path/to/voice-dir` — override the default Piper voice directory.
- `HUMANOIDE_TTS_RATE=1.1` — speech rate; `>1` faster, `<1` slower. Default `1.0`.
- `HUMANOIDE_TTS_ENGINE=say` — use macOS `say` instead of the Piper worker. Much lower first-audio latency; voice quality depends on installed system voices. Default `worker`.
- `HUMANOIDE_TTS_VOICE_SAY=Samantha` — `say` voice name when `HUMANOIDE_TTS_ENGINE=say`. Default `Daniel (Enhanced)` (requires the Enhanced voice to be downloaded via System Settings → Accessibility → Spoken Content; falls back to default Daniel if not installed). List voices with `say -v '?'`.

Example:

```bash
HUMANOIDE_AUTOSTART=example-cnn-headline pnpm dev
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

See `runbooks/example-hn-headline.md` for a working example.

By default the `runbooks/` directory is gitignored; the `example-*.md` files are an exception, so checked-in examples remain shareable. Your own demo runbooks stay local.

## Tests

```bash
pnpm test          # vitest run (~110 tests)
pnpm typecheck     # both tsconfigs
pnpm build         # full electron-vite build
```

### Standalone TTS worker smoke

The production TTS path is a long-lived worker subprocess that loads the
sherpa-onnx VITS model once at startup. Drive it directly from the shell to
verify audio + voice files without launching Electron:

```bash
{ printf '%s\n' '{"cmd":"synth","id":1,"text":"hello worker smoke","rate":1.0}'; sleep 3; printf '%s\n' '{"cmd":"quit"}'; sleep 1; } \
  | /opt/homebrew/bin/node scripts/tts-worker.mjs --voice-dir resources/voices/en_US-ryan-high
```

Expected stdout (two JSON lines):

```
{"kind":"ready","sampleRate":<n>}
{"kind":"done","id":1,"ok":true}
```

You should also hear "hello worker smoke" through the system speakers; the
script exits 0 once the synth completes and the quit command flushes.

The `sleep 3` keeps stdin open while the worker plays audio — otherwise the
parent EOF would trip the worker's orphan-prevention safety net
(`process.stdin.on('close', ...)`) and the synth would be cut short. In real
use the Electron main process keeps the pipe open for the worker's lifetime,
so this only matters for one-shot CLI smokes.

## Architecture in 30 seconds

- **Main process** hosts: `TerminalController` (node-pty), `BrowserController` (Chromium `BrowserView` driven via CDP), `Performer` (paces typing + cursor tween + abort), `DemoStateMachine` (idle/starting/running/paused/stopped/done/errored), `ToolRegistry` (the action surface), and an `AgentCli` wrapper that spawns `claude` in stream-json mode.
- **Two renderers**: Controller (chat + transport) and Viewport (full-bleed surface + narration caption). IPC carries a `target: 'controller' | 'viewport'` discriminator.
- **Tool dispatch**: the main process exposes a tiny HTTP server on `127.0.0.1:<random>`. Each session gets a `bin/humanoide` bash wrapper (prepended to `PATH`) which POSTs to `http://127.0.0.1:$HUMANOIDE_PORT/tool/<name>`. The agent calls actions via its native Bash tool, e.g. `humanoide narrate '{"text":"Hi"}'`.

## Hearing the narration in Zoom / Meet / Teams

The Narration window plays TTS audio through your default system output. When
you screen-share the Narration window, enable **Share computer sound**
(Zoom: "Share Sound" checkbox in the share dialog; Meet/Teams: equivalent
"Share audio" toggle). Participants hear the narration as system audio in
parallel with your real microphone — no virtual audio device required.

If TTS fails to initialize (missing voice files, native module unavailable),
the demo runs identically to before: captions only, no audio. A one-time
warning appears in the Controller event log.

## Scope

This is a POC. TTS (Piper-format VITS via sherpa-onnx-node) is in scope as of this iteration.
Still out of scope: STT/voice prompts, virtual mic routing, single-window
fallback, recording/replay, native Mac app control beyond browser/terminal,
code-signing, multi-demo concurrency.

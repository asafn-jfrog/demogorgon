# agent_humanoide — Design Spec

**Date:** 2026-05-11
**Status:** Approved (brainstorming phase complete)
**Type:** POC

## 1. Goal & Audience

A POC Mac app that lets a human presenter run **live, screen-shared demos** driven by an LLM agent. The presenter writes a Markdown **runbook** per demo. At demo time, they pick a runbook and the agent performs the demo inside an embedded viewport (terminal or browser), with human-like pacing, on-screen narration, and always-on chat steering.

**Primary audience for the demos produced:** live audience over screen-share / in-room (sales calls, conference talks, internal demos). Reliability and predictability are first-class requirements.

**Primary user of the app:** the presenter — talks over the demo, steers the agent in chat when needed.

## 2. End-to-end User Flow

1. **Launch.** Window opens. Top-bar shows a **demo picker** populated from the configured `runbooks/` directory.
2. **Pick a runbook.** Click an entry in the picker. The chat panel shows the agent's intro ("Ready to run *User signup → first login*. Any variations before we start, or just go?"). The viewport pre-stages the demo's start surface (e.g., browser navigates to `start_url`, or terminal opens with `start_command`).
3. **Start.** User clicks **Start** or types a tweak in chat (*"use a Gmail address this time"*). Agent begins execution.
4. **Run.** Step by step, with character-by-character typing, visibly-tweened mouse cursor, and bottom-of-viewport narration captions. `say`-block lines are spoken verbatim.
5. **Steer (any time).** User can chat *"pause"*, *"skip this step"*, *"now show the failure case"*, etc. Agent adapts mid-flight.
6. **End.** Agent narrates wrap-up via `end_demo`. State returns to idle. Top-bar offers "Run again" or another runbook.

## 3. Window Layout — two-window architecture

The app launches **two top-level windows** managed by a single Electron main process. The presenter uses two monitors: the **Viewport** goes on the screen-shared display; the **Controller** stays on the presenter's other display.

Runbook is picked from the Controller's top-bar dropdown (or set via config). No runbook-list sidebar.

### 3.1 Viewport window (audience-facing)

```
┌──────────────────────────────────────────────────────────────┐
│                                                              │
│                     VIEWPORT                                 │
│              (terminal or browser, full-bleed)               │
│                                                              │
│                                                              │
│   ┌──────────────────────────────────────────────────────┐  │
│   │ ▶  Now clicking "Start free"…                        │  │
│   └──────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────────┘
```

- Full-bleed demo surface — swaps between `xterm.js` and a Chromium `BrowserView`.
- **Narration caption overlay** at the bottom — large, readable from across the room.
- **No transport controls, no chat, no chrome.** Designed to be screen-shared directly into Zoom/Meet/etc.
- Default window size targets 16:9 at a typical screen-share resolution. Full-screenable.

### 3.2 Controller window (presenter-facing)

```
┌──────────────────────────────────────────────────────────────┐
│  agent_humanoide        Demo: auth-flow ▾                    │
│  ▶ Start   ⏸ Pause   ⏹ Stop          Step 3/5   ● running    │  ← top bar
├──────────────────────────────────────────────────────────────┤
│  Chat                                                        │
│  ─────                                                       │
│  user:  run auth-flow                                        │
│  agent: Ready to walk through signup → first login…          │
│  ▸ narrate_verbatim("Watch what happens when I submit")      │
│  ▸ browser_click("button.start-free")                        │
│  ⏸ paused                                                    │
│                                                              │
│                                                              │
│  ┌────────────────────────────────────────────────────────┐ │
│  │ steer the demo…                                        │ │
│  └────────────────────────────────────────────────────────┘ │
│                                                              │
│  [phase 2: voice input/output controls mount here]          │
└──────────────────────────────────────────────────────────────┘
```

- **Top bar:** demo picker, transport controls (Start / Pause / Stop), step indicator, state pill.
- **Chat + event log** (single scroll pane): three event types (user messages, agent text replies, system/tool events) — the same stream from §6.3, now its own dedicated pane.
- **Phase 2 mount points** for voice (parked in §11; the layout reserves room).

### 3.3 Why two windows
- Clean separation: presenter UI never bleeds into the audience-facing share.
- Lets the presenter use a real second monitor for steering — much better ergonomics than picture-in-picture.
- Both windows are renderer processes off the same Electron main process; the MCP server, Performer, CLI subprocess, and surface controllers all stay in one place (§5.1).

### 3.4 Out of scope for POC
- Single-window fallback mode (one-monitor presenters).
- Live mini-viewport mirror inside the Controller (presenter glances at the second screen).

## 4. Runbook Format

A runbook is a single Markdown file in the configured `runbooks/` directory. YAML frontmatter pins the deterministic bits; the body is natural language plus mandatory verbatim `say` blocks.

### 4.1 Frontmatter

```yaml
id: auth-flow                       # unique key, used in chat
title: User signup → first login    # display name in the top-bar picker
surface: browser                    # 'browser' | 'terminal' (agent may switch mid-demo)
start_url: https://app.example.com  # browser surface only
start_command: ~                    # terminal surface only
variables:
  email: "{{random_email}}"
  org_name: "Acme Inc"
duration: "~2 min"
pacing: human                       # 'human' (default) | 'fast'
```

### 4.2 Body — steps and `say` blocks

Steps are sectioned by `## Step N — title` headings. Body text under each heading is **agent instructions** (what to do); free-form narration cues are paraphrased.

Verbatim narration uses fenced code blocks with the `say` language tag. Multiple `say` blocks can appear anywhere in the runbook.

```markdown
## Step 1 — Land on the marketing site
Make sure the homepage is loaded.

​```say
Hi everyone — today I want to walk you through what happens
when a brand-new user signs up for {{org_name}}.
​```

Point out the "Start free" button in the top right.

## Step 2 — Start signup
Click "Start free".

​```say
Notice how the form pre-fills the org name from the URL.
​```

## Step 3 — Submit and arrive on onboarding
Type `{{email}}` and a strong password.

​```say
Watch what happens when I submit — pay attention to the loading state.
​```

Submit. Wait for the welcome page.

​```say
And we land on the onboarding flow. That's the whole first-time experience.
​```
```

### 4.3 Rules

- `say` blocks are **mandatory**: spoken verbatim, in order, via `narrate_verbatim`. Agent must never paraphrase.
- `{{variable}}` substitution is resolved once at the start of the demo, before injection into the agent. Substitution applies inside `say` blocks too.
- Skipping a step via chat skips its `say` blocks. The agent surfaces this in chat (*"Skipping step 2 — that drops one mandatory line"*) so it's never silent about it.
- Step body text is **instructions to the agent**, not literal narration. The agent paraphrases when narrating step intent (via `narrate`).

## 5. Agent Loop + Tool Surface

We do **not** implement an agent loop. The LLM provider is an external CLI (Claude Code by default, Cursor CLI optional), spawned as a child process. We expose our demo-control tools to it via an embedded **MCP server**.

### 5.1 Architecture

```
                        ┌────────────────────────────────────────┐
                        │  Electron main process                 │
                        │                                        │
   chat input  ───────▶ │  Chat router ──┐                       │
   (from Controller)    │                │ stdin (stream-json)   │
                        │                ▼                       │
                        │   CLI subprocess:                      │
                        │   claude --output-format stream-json    │
                        │   (or cursor-agent equivalent)         │
                        │                │ MCP (stdio)           │
                        │                ▼                       │
                        │   Embedded MCP server (our tools)      │
                        │                │                       │
                        │                ▼                       │
                        │   Performer (pacing, cancel)           │
                        │     ├─ TerminalController (PTY)        │
                        │     └─ BrowserController (CDP)         │
                        └─────┬─────────────────────────┬────────┘
              IPC (target:    │                         │  IPC (target:
              'controller')   │                         │  'viewport')
                              ▼                         ▼
                  ┌───────────────────────┐  ┌───────────────────────┐
                  │  Controller window    │  │  Viewport window      │
                  │  (renderer)           │  │  (renderer)           │
                  │  • top bar / picker   │  │  • xterm.js mount     │
                  │  • chat + event log   │  │  • BrowserView mount  │
                  │  • transport buttons  │  │  • narration caption  │
                  └───────────────────────┘  └───────────────────────┘
```

**IPC contracts include a `target: 'controller' | 'viewport'` discriminator** so events from main are routed to the right window. Examples: surface-swap and narration-caption events go to `viewport`; chat events, transport state, and the event log go to `controller`.

### 5.2 LLM-provider integration

- **Claude Code (default):** `claude -p --output-format stream-json --input-format stream-json`. We launch it in a per-demo session directory (see 5.4) so its auto-loaded `CLAUDE.md` carries our preamble.
- **Cursor CLI (optional, behind `LLM_PROVIDER=cursor`):** equivalent stream/headless mode; preamble lives in `AGENTS.md` / `.cursor/rules` inside the session directory.
- Either CLI is **already authenticated** by the user — the app never handles API keys.
- The CLI handles tool-loop, retries, error recovery, streaming. We handle tool execution and UI.

### 5.3 Tool catalog (exposed via MCP)

| Tool | Purpose |
|---|---|
| `narrate(text)` | Free-form narration. Caption overlay + chat log. Agent paraphrases step intent. |
| `narrate_verbatim(text)` | The `say`-block tool. Bolder caption styling, no paraphrase. |
| `pause(ms)` | Explicit pause for dramatic effect. |
| `switch_surface('browser' | 'terminal')` | Swap the viewport. |
| `browser_goto(url)` | Navigate. |
| `browser_click(selector_or_text)` | Click. Accepts a CSS selector or fuzzy visible-text match; controller picks the best matching element. Fake cursor tweens to target, then clicks. |
| `browser_type(selector, text)` | Character-by-character into a field. |
| `browser_wait(condition, timeout_ms)` | Wait for a selector or visible text. |
| `browser_screenshot()` | Vision fallback when state is ambiguous (used sparingly). |
| `browser_eval(js)` | Escape hatch — read DOM, fire custom events. |
| `terminal_run(cmd, wait_for_pattern?)` | Run a shell command in the active PTY. |
| `terminal_type(text, with_enter)` | Char-by-char into the active PTY. |
| `terminal_send_keys(keys)` | Ctrl-C, arrows, tab, etc. |
| `chat_post(text)` | Agent's voice in the chat panel (distinct from on-viewport narration). |
| `step_marker(n)` | Optional — emitted at step boundaries, used to drive the "Running step N of M" indicator. |
| `end_demo(summary)` | Finish; return to idle. |

### 5.4 Session directory & runbook injection

When the user hits Start, the app creates a session directory containing:

```
.demo-session/
├── CLAUDE.md         # (or AGENTS.md for Cursor) — preamble: role, tools, rules
└── runbook.md        # parsed runbook with {{variables}} resolved
```

The CLI subprocess is launched with that directory as CWD; its auto-loaded preamble file constrains behaviour. The first user message we inject is just: *"Begin the demo following runbook.md."*

### 5.5 Preamble (system-prompt rules)

Hard rules in `CLAUDE.md` / `AGENTS.md`:

- Execute `say` blocks in order, verbatim, via `narrate_verbatim`. Never paraphrase a verbatim line.
- Default human pacing (the Performer enforces this — don't think about timing).
- Between actions, watch chat for steering. On "pause" or "stop", halt and acknowledge via `chat_post`.
- On step failure (selector not found, command non-zero exit): narrate the obstacle, try one fallback, then `chat_post` for guidance — don't silently retry forever.
- Never invent new `say` lines. Paraphrase only non-say content.
- Use only the MCP tools listed; do not use the CLI's built-in shell/file-edit capabilities to drive the demo.

### 5.6 Pacing & fake-cursor implementation (Performer)

- `browser_type` writes one char per ~40–80ms to the field.
- `terminal_type` writes one char per ~40–80ms to the PTY.
- `browser_click` runs in two phases: animate a CSS-injected fake-cursor overlay from current coords to target coords over ~500–800ms, then dispatch the click via CDP.
- `narrate_verbatim` reveals the caption typewriter-style (~25ms/char), then auto-pauses 500ms.
- The fake cursor is a fixed-position `<div>` injected into the BrowserView's page via CDP `Runtime.evaluate`. Position is tweened from JS.

### 5.7 Cancellation

Each long-running tool implementation accepts an `AbortSignal`. The Performer holds an `AbortController` per in-flight call. A "pause" or "stop" command flips the signal; the tool checks between micro-steps (each character, each tween frame) and halts cleanly, returning a structured result like `{status: "aborted", partial: "..."}` to the CLI.

## 6. Steering + Execution State Model

The CLI owns the conversation loop. We own execution state so the UI can show what's happening and the Performer can mediate when needed.

### 6.1 State machine (our side)

```
idle  ──[user clicks Start]──▶  starting
                                    │ (runbook parsed, surface staged)
                                    ▼
                                running ◀─[resume]── paused
                                  │  │                  ▲
                                  │  ├──[pause cmd]─────┘
                                  │  ├──[stop cmd]───▶ stopped
                                  │  ├──[end_demo]───▶ done
                                  │  └──[fatal err]──▶ errored
                                  ▼
                                running (continues)
```

### 6.2 Command semantics

- **Pause** — forward "Pause requested. Acknowledge in chat and wait." as a user message. Performer flips a `paused` flag; subsequent tool calls return `{status: "paused"}` instead of executing. In-flight typing/tween halts via abort.
- **Resume** — clear `paused`, forward "Resume." as a user message.
- **Skip / jump** — forward as a user message ("skip this step" / "go to step 4"). CLI re-plans. UI step indicator updates via `step_marker`.
- **Steer / improvise** — forward as a user message. CLI handles re-plan inside the same conversation.
- **Stop** — SIGINT to the CLI subprocess + abort in-flight tool. State → `stopped`. Viewport stays as-is.
- **End-of-demo** — CLI calls `end_demo(summary)`. We display the summary in chat. State → `done`.

### 6.3 Chat panel rendering

Three event types, distinct styling:

1. **User messages** — what you typed.
2. **Agent replies** — text from the CLI's `assistant` stream.
3. **System events** — italic gray: `▸ narrate_verbatim("Watch what happens…")`, `▸ browser_click("button.start-free")`, `⏸ paused`, `⏹ stopped`. Sourced from the MCP server / Performer.

## 7. Project Structure

```
agent_humanoide/
├── package.json
├── tsconfig.json
├── electron.vite.config.ts          # vite-based dev/build
├── README.md
├── .env.example                     # LLM_PROVIDER=claude|cursor, etc.
├── .gitignore                       # includes runbooks/, .superpowers/, .demo-session/
│
├── runbooks/                        # user's demos (gitignored)
│   └── example-auth-flow.md
│
├── src/
│   ├── main/                        # Electron main process
│   │   ├── index.ts                 # window + IPC wiring
│   │   ├── agent/
│   │   │   ├── cli.ts               # spawn claude / cursor-agent (stream-json I/O)
│   │   │   ├── session.ts           # per-demo session dir + CLAUDE.md/AGENTS.md
│   │   │   └── prompts.ts           # preamble templates
│   │   ├── mcp/
│   │   │   ├── server.ts            # MCP server (stdio) hosting our tools
│   │   │   └── tools/               # grouped by surface
│   │   │       ├── narrate.ts       # narrate + narrate_verbatim
│   │   │       ├── pause.ts
│   │   │       ├── surface.ts       # switch_surface
│   │   │       ├── browser.ts       # browser_goto/click/type/wait/screenshot/eval
│   │   │       ├── terminal.ts      # terminal_run/type/send_keys
│   │   │       ├── chat-post.ts
│   │   │       ├── step-marker.ts
│   │   │       └── end-demo.ts
│   │   ├── performer/
│   │   │   ├── pacing.ts            # char-by-char typing, cursor tween
│   │   │   ├── abort.ts             # cancellation tokens
│   │   │   └── state.ts             # idle | starting | running | paused | ...
│   │   ├── surfaces/
│   │   │   ├── terminal.ts          # node-pty session
│   │   │   ├── browser.ts           # BrowserView + webContents.debugger (CDP)
│   │   │   └── cursor-overlay.ts    # JS-injected fake cursor
│   │   └── runbook/
│   │       ├── parser.ts            # frontmatter + step/say-block split
│   │       └── types.ts
│   │
│   ├── renderer/                    # React UI — two windows, two entry points
│   │   ├── shared/
│   │   │   ├── ipc-bridge.ts        # typed renderer-side IPC client
│   │   │   └── theme.ts
│   │   ├── controller/              # presenter window (second monitor)
│   │   │   ├── index.html
│   │   │   ├── main.tsx
│   │   │   ├── App.tsx
│   │   │   └── components/
│   │   │       ├── TopBar.tsx       # demo picker, state pill, ▶ ⏸ ⏹, step indicator
│   │   │       ├── ChatPanel.tsx    # chat + event log (user / agent / tool events)
│   │   │       └── VoiceMount.tsx   # phase-2 placeholder
│   │   └── viewport/                # audience window (shared screen)
│   │       ├── index.html
│   │       ├── main.tsx
│   │       ├── App.tsx
│   │       └── components/
│   │           ├── Surface.tsx      # swaps terminal ↔ browser mount
│   │           ├── Terminal.tsx     # xterm.js mount
│   │           └── NarrationBar.tsx # bottom caption overlay
│   │
│   └── shared/
│       ├── ipc-contracts.ts         # typed IPC channels (zod)
│       └── types.ts                 # runbook + state types
│
└── docs/superpowers/specs/
    └── 2026-05-11-agent-humanoide-design.md
```

## 8. Key Dependencies

- `electron`, `electron-vite`, `electron-builder`
- `react`, `react-dom`
- `node-pty`, `xterm`, `@xterm/addon-fit`
- `@modelcontextprotocol/sdk`
- `gray-matter` (frontmatter parsing)
- `zod` (IPC + tool-input validation)

Browser control uses Electron's built-in `webContents.debugger` (CDP) — no extra dependency.

## 9. Scope Boundary

### 9.1 In scope for POC
- **Two-window app**: Viewport window (audience-facing, screen-shared) + Controller window (presenter-facing, second monitor)
- Embedded xterm.js terminal driven by node-pty (Viewport)
- Embedded Chromium BrowserView driven by CDP (Viewport)
- Fake cursor overlay (visible mouse movement)
- Character-by-character typing for both surfaces
- Narration caption overlay (Viewport)
- Top bar with demo picker, transport (Start/Pause/Stop), step indicator, state pill (Controller)
- Chat + event-log pane (Controller): three event types rendered with distinct styling
- Markdown runbook parsing (frontmatter + step + `say` blocks), with `{{var}}` substitution
- Embedded MCP server with the tool list from §5.3
- Performer with pacing + AbortController
- CLI subprocess: Claude Code default, Cursor CLI behind config flag
- Stream-JSON event routing → Controller event log
- One worked example runbook
- Pause / resume / stop / skip / steer via chat

### 9.2 Out of scope for POC
- Voice — TTS for agent narration **and** STT for steering. Reserved for phase 2; layout already has a mount point.
- Single-window fallback (one-monitor presenters)
- Live mini-viewport mirror inside the Controller
- Native Mac app control (no computer-use API)
- Recording / replay
- Runbook editor inside the app (any markdown editor works)
- Code-signing / notarization
- Multi-demo concurrency
- Auth, user accounts, analytics, telemetry
- Rewind / undo
- Variable hot-edit mid-demo (variables resolve once at start; mid-demo changes go via natural-language chat)

## 10. How to Run (POC dev loop)

1. `pnpm install`
2. Have Claude Code (or Cursor CLI) installed and authenticated on the Mac.
3. `pnpm dev` — opens the app pointed at `./runbooks/`
4. Drop `.md` files into `runbooks/`; they appear in the top-bar picker.

## 11. Open Questions & Parked Items

### Open questions (validate during implementation)
- Whether the CLI's own opinions (Claude Code's tendency to do shell/file work) will need additional preamble guard-rails beyond what's drafted in §5.5. To be validated empirically.
- Whether the fake-cursor overlay is reliable across all sites (positioning relative to scrolled viewport, iframes). May need a small DOM-coords helper.
- Whether `step_marker` is reliable enough to drive UI, or whether we should infer step boundaries from `narrate_verbatim` calls matching `say` blocks.

### Phase 2 (post-POC)
- **Voice.** TTS for agent narration (mirrors `narrate` / `narrate_verbatim` captions as spoken audio). STT for steering (presenter talks to mic instead of typing). Controller window's layout reserves a mount point.
- **Single-window fallback** for one-monitor presenters.
- **Live mini-viewport mirror** in Controller.
- **Recording / replay** of executed demos.

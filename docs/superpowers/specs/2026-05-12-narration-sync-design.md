# Narration ↔ Viewport Tight Coupling — Design

**Date:** 2026-05-12
**Status:** Brainstorming complete; awaiting user review before implementation plan
**Scope:** Eliminate the structural desync between what the agent narrates and what is actually on screen in the Viewport. The agent must (a) know what is on screen before it narrates, and (b) have its scripted captions atomically bound to observable screen transitions.

---

## 1. Problem

Today the agent operates **open-loop on screen state**. Tool calls return primitive results (`browser_eval` returns a JS value, `browser_wait` returns ok), but **no return value carries a snapshot of the surface**, so the agent narrates from its plan rather than from observation. On top of that, captions are dispatched the instant the agent calls `narrate` / `narrate_verbatim` — there is no link between caption timing and the observable transition the caption is describing. TTS is queued (up to 8 deep), so audio can lag the visible action by seconds.

User-observed symptoms (confirmed during brainstorming):

- **Semantic drift** — agent describes the wrong thing; mental model of the screen is stale.
- **Stale narration** — caption fires long after the action; TTS queue lag amplifies.
- **Skipped sync points** — long-running actions (typing, OAuth redirect, npx install) play out in silence.

Premature narration is *not* a primary symptom — the agent is almost always *behind* the screen, not ahead.

## 2. Goal

1. The agent has structured ground truth about the current surface at every decision point.
2. The runbook author can declare per-step sync milestones; scripted captions fire **at** the observable transition, not before or after.
3. Free-form narrations (recovery, mid-action commentary) are bounded by what the agent just observed — no narration from imagination.

## 3. Design decisions (frozen via brainstorming)

| Decision | Choice | Rationale |
|---|---|---|
| Screen feedback to the agent | **Auto-attach `screen` snapshot to every viewport-affecting tool return** | No extra agent calls; predictable; agent narrates from the snapshot it just received. |
| Milestone granularity | **Step-level only — every step *is* a milestone** | Matches existing runbook structure; one sync point per step; no DSL explosion. |
| Milestone declaration | **Inline `expect` block in the step body** | Reads like the existing `say` block. Convention: an `expect` immediately preceding a `say` binds the two. |
| Free-form `narrate` policy | **Stays available, but each call MUST cite the latest snapshot** | Long actions remain narrated; semantic drift bounded by a checkable rule. |
| Caption ↔ TTS coupling for bound say blocks | **Atomic — fire together when the expectation resolves** | Same handler tick; removes the queue-lag desync. |
| Backward compatibility | **`expect` is opt-in per step** | Existing runbook keeps working; we add milestones incrementally. |

## 4. Architecture overview

```
┌────────────────────────────────────────────────────────────────┐
│ Agent (Claude Code subprocess)                                 │
│   reads runbook (now contains expect blocks)                   │
│   issues tool calls via `humanoide <tool> '<json>'`            │
└──────────────────┬─────────────────────────────────────────────┘
                   │
                   ▼  HTTP tool server (existing)
┌────────────────────────────────────────────────────────────────┐
│ Main process                                                   │
│   Tool registry                                                │
│     • expect_screen (NEW) ── observes → atomically fires       │
│         caption + TTS for the bound `say`                      │
│     • browser_* / terminal_* / switch_surface (existing,       │
│         augmented to return a `screen` snapshot)               │
│   ScreenService (NEW) ── owns snapshot + expect/poll loop      │
│     • browser source: window.__humanoideSnapshot()             │
│         (injected on did-finish-load, idempotent)              │
│     • terminal source: pty buffer + xterm geometry mirror      │
│   TtsService (existing, queue depth lowered 8 → 2)             │
└────────────────────────────────────────────────────────────────┘
```

No new IPC channels. No new windows. The Narration window keeps receiving on `NarrationCaption`; both `narrate_verbatim` (un-bound) and `expect_screen` (bound) dispatch through the same channel.

## 5. Runbook DSL change

A third fenced block kind alongside `say` and prose: `expect`. YAML body.

Convention: an `expect` block **immediately followed by a `say` block** binds the pair — the engine fires the say only when the expect resolves.

```
## Step 4 — Drill into Access Tokens

```expect
selector: 'button[data-cy="generateAdminTokenBtn"]'
timeout_ms: 8000
on_timeout: narrate_recovery   # narrate_recovery | skip_say | fail_step
```

```say
Access tokens are JFrog's first-class way to talk to the platform
programmatically...
```

Click `button[data-cy='sideFrameHoverMenuItemAccessTokens']` via
browser_eval (...)
```

Rules:

- An `expect` block must declare at least one of: `selector`, `text`, `url_includes`, `terminal_pattern`. Optional: `timeout_ms` (default 8000), `on_timeout` (default `narrate_recovery`).
- The `say` block that **immediately** follows an `expect` is marked `boundToExpect: true` at parse time. It is fired by `expect_screen`, not by `narrate_verbatim`. "Immediately" means with no intervening `instruction` or `say` block — only whitespace between the two fenced blocks. An `expect` block with any other block kind between it and the next `say` is a parse-time warning (the expect is orphaned; the say falls back to un-bound behavior).
- A `say` block with no preceding `expect` keeps today's behavior (immediate, via `narrate_verbatim`).
- `on_timeout` semantics:
  - `narrate_recovery` (default) — tool returns `{ok:false, reason:'timeout'}`; the agent must narrate the failure in plain English and attempt a fallback.
  - `skip_say` — tool returns `{ok:false, skipped:true}`; no caption fires (use when the screen may already be past this point in a stateful session).
  - `fail_step` — propagates a step-level failure; agent escalates via `chat_post` + parallel `narrate`.

Parser change (`src/main/runbook/parser.ts`):

```ts
type Block =
  | { kind: 'instruction'; text: string }
  | { kind: 'say'; text: string; boundToExpect: boolean }
  | { kind: 'expect'; spec: ExpectSpec };
```

`boundToExpect` is precomputed at parse time so the prompt renderer and tests can reason about pairing without re-scanning blocks.

## 6. New tool: `expect_screen`

One new tool. Atomically: observe → caption + TTS → return.

```ts
// src/main/mcp/tools/expect-screen.ts
{
  name: 'expect_screen',
  description: 'Wait for an observable screen transition, then atomically fire the bound say caption + TTS.',
  inputSchema: z.object({
    selector:         z.string().optional(),
    text:             z.string().optional(),
    url_includes:     z.string().optional(),
    terminal_pattern: z.string().optional(),
    timeout_ms:       z.number().int().positive().default(8000),
    say:              z.string().min(1),
    on_timeout:       z.enum(['narrate_recovery','skip_say','fail_step']).default('narrate_recovery'),
  }).refine(
    v => !!(v.selector || v.text || v.url_includes || v.terminal_pattern),
    { message: 'at least one expectation field required' },
  ),
  handler: async (args, ctx) => {
    const observed = await ctx.screen.expect(args);
    if (observed.ok) {
      const id = ctx.nextUtteranceId();
      ctx.sendToNarration(ctx.CHANNELS['NarrationCaption']!, { text: args.say, verbatim: true });
      ctx.tts.speak(id, args.say);
      return { ok: true, screen: observed.screen };
    }
    if (args.on_timeout === 'skip_say') {
      return { ok: false, reason: 'timeout', skipped: true, screen: observed.screen };
    }
    if (args.on_timeout === 'fail_step') {
      return { ok: false, reason: 'timeout', fail_step: true, screen: observed.screen };
    }
    return { ok: false, reason: 'timeout', screen: observed.screen };
  },
}
```

Atomicity: caption (`sendToNarration`) and TTS (`ctx.tts.speak`) fire in the same handler tick, immediately after the expectation resolves. Today's queue lag for bound captions is structurally impossible — the caption is buffered nowhere before the transition is observed.

## 7. New service: `ScreenService`

Lives at `src/main/surfaces/screen.ts`. Two methods, one shape.

```ts
export interface ScreenSnapshot {
  surface: 'browser' | 'terminal';
  at: number;
  browser?: {
    url: string;
    title: string;
    visible_text: string;   // truncated to ~800 chars
    interactive: Array<{    // top ~20 visible interactive elements
      role: 'button' | 'link' | 'input' | 'select';
      label: string;
      selector: string;     // prefers data-cy / id / aria-label hash
    }>;
  };
  terminal?: {
    cols: number;
    rows: number;
    cursor: { row: number; col: number };
    tail: string;           // last ~40 lines, ANSI-stripped
    last_line: string;
  };
}

export interface ExpectSpec {
  selector?: string;
  text?: string;
  url_includes?: string;
  terminal_pattern?: string;
  timeout_ms?: number;
}

export interface ScreenService {
  snapshot(): Promise<ScreenSnapshot>;
  expect(spec: ExpectSpec): Promise<{ ok: boolean; screen: ScreenSnapshot }>;
}
```

### 7.1 Source of truth — browser

A single injected page script `window.__humanoideSnapshot()` returns the structured shape. Lives in the same injection block as the existing `__humanoideCursor` cursor overlay (`src/main/surfaces/browser.ts`), re-injected on `did-finish-load` (the existing listener). Idempotent guard on `window.__humanoideSnapshot`.

Implementation sketch (page-side):

```ts
window.__humanoideSnapshot = () => {
  const interactive = Array.from(document.querySelectorAll(
    'button, a[href], input, select, [role="button"], [role="link"]'
  ))
    .filter(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && r.top < innerHeight && r.bottom > 0;
    })
    .slice(0, 20)
    .map(el => ({
      role: el.tagName === 'A' ? 'link' : el.tagName === 'INPUT' ? 'input'
          : el.tagName === 'SELECT' ? 'select' : 'button',
      label: (el.getAttribute('aria-label') || el.innerText || el.value || '').trim().slice(0, 60),
      selector: el.getAttribute('data-cy')
        ? `[data-cy="${el.getAttribute('data-cy')}"]`
        : el.id ? `#${el.id}` : '',
    }));
  return {
    url: location.href,
    title: document.title,
    visible_text: document.body.innerText.slice(0, 800),
    interactive,
  };
};
```

Service calls it via `webContents.executeJavaScript('JSON.stringify(window.__humanoideSnapshot())')` and parses.

### 7.2 Source of truth — terminal

The existing pty output sink in `src/main/surfaces/terminal.ts` already buffers chunks. `ScreenService` taps the same buffer, ANSI-strips for `tail`/`last_line`, and reads `cols/rows/cursor` from a small mirror maintained in main (already partly there from `terminal_send_keys` plumbing — extend if needed).

### 7.3 `expect()` — polling, not observers

150 ms poll loop until match or timeout. Matching per field:

- `selector` — `document.querySelector(selector)` truthy.
- `text` — `document.body.innerText` contains the text (case-insensitive).
- `url_includes` — `location.href` contains substring.
- `terminal_pattern` — regex match against the pty tail buffer accumulated since poll start.

Polling, not MutationObserver, because: (a) terminal already has `wait_for_pattern` event-driven plumbing we can reuse, (b) DOM mutation observers on injected scripts get noisy on modern SPAs, (c) 150 ms poll latency is well under audience perception for human-paced demos. If needed later, the implementation can transparently swap in an observer without changing the tool surface.

### 7.4 Auto-attach to existing tool returns

`snapshot()` runs once at the end of every viewport-affecting tool handler. Tools augmented to include `screen: ScreenSnapshot` in their successful return:

- `browser_goto`, `browser_click`, `browser_type`, `browser_wait`, `browser_eval`, `browser_screenshot`
- `terminal_run`, `terminal_type`, `terminal_send_keys`
- `switch_surface`

The `screen` field is additive — existing fields stay unchanged, no breaking change to current callers.

Overhead budget: ~10–30 ms per viewport tool call (one `executeJavaScript` round-trip + small JSON serialize). Acceptable for human-paced demos. If a specific tool ever needs to skip the augmentation, the call site can pass an opt-out flag — not added preemptively.

## 8. Agent prompt updates (`src/main/agent/prompts.ts`)

Three changes to `renderPreamble()` and one to `renderResolvedRunbook()`.

### 8.1 Tool catalog adds `expect_screen`

```
- `expect_screen { selector?, text?, url_includes?, terminal_pattern?,
                   timeout_ms?, say, on_timeout? }`
  — wait for a screen transition, then fire the bound say caption atomically.
  Use this whenever the runbook step has an `expect` block immediately
  preceding a `say` block.
```

### 8.2 New hard rule — bound say blocks must use `expect_screen`

> **Bound `say` blocks fire only via `expect_screen`.** When a step contains an `expect` block immediately followed by a `say` block, call `expect_screen` with the expect spec AND the say text in one call. Do NOT call `narrate_verbatim` for that say block — `expect_screen` fires it for you when the screen lands. Un-bound `say` blocks (no preceding `expect`) still go via `narrate_verbatim`.

Rule 1 also gets a small amendment: "Execute every `say` block VERBATIM, in order, via **either** `narrate_verbatim` (un-bound) **or** `expect_screen` (bound)."

### 8.3 Rule 8 (sync-to-screen) rewrite — free-narrate must cite the snapshot

> **Free-form `narrate` calls must be grounded in the latest `screen` snapshot.** Every viewport tool return now includes a `screen` object describing what is actually on the surface (URL, visible text, interactive elements, terminal tail). Every `narrate` call must describe what is in that snapshot, not what you planned to do. If your most recent tool result has no `screen` field, the screen state is stale — issue a no-op screen probe (e.g. a small `browser_eval` returning a constant, which still includes a fresh snapshot) before narrating. Forbidden: narrating an action you have not yet performed; narrating a state the snapshot does not support; narrating "waiting for X" when the snapshot already shows X is present.

### 8.4 Runbook renderer emits `expect` blocks

`renderResolvedRunbook()` adds an `expect` branch alongside the existing `say` and `instruction` branches:

```ts
} else if (block.kind === 'expect') {
  lines.push('```expect');
  lines.push(yamlStringify(block.spec).trimEnd());
  lines.push('```');
  lines.push('');
}
```

So the agent sees the same `expect` blocks the author wrote.

## 9. TTS queue depth

`MAX_TRACKED_UTTERANCES` in `src/main/tts/service.ts` drops from 8 to 2. Bound captions arrive at observation time, so deep queuing is no longer needed and aggravates the lag flagged in the problem statement.

## 10. Testing

### 10.1 Unit / integration

- `tests/runbook-parser-expect.test.ts` — parses an `expect` block, asserts schema validation, asserts `boundToExpect: true` on a say immediately after an expect and `false` otherwise. Asserts a free-floating expect with no following say is parsed but flagged.
- `tests/expect-screen-tool.test.ts` — three cases against a fake `ScreenService`:
  1. Match within timeout → asserts `sendToNarration` called with `NarrationCaption` + the verbatim flag, `tts.speak` called, return `{ok:true, screen}`.
  2. Timeout with `narrate_recovery` → asserts neither dispatch happened, return `{ok:false, reason:'timeout', screen}`.
  3. Timeout with `skip_say` → returns `{ok:false, skipped:true, screen}`, no dispatch.
- `tests/screen-snapshot-attach.test.ts` — drive each augmented tool through the registry with fake surfaces, assert every successful return includes a `screen` field of the right shape.
- `tests/narration-routing.test.ts` (existing) — extend to assert `expect_screen` dispatches through `NarrationCaption` (not a separate channel) and is recorded in the existing SystemEvent log.

### 10.2 Integration smoke

```bash
rm -f /tmp/humanoide-dev.log
HUMANOIDE_AUTOSTART=1 pnpm dev > /tmp/humanoide-dev.log 2>&1 &
until grep -qE 'end_demo|CLI exited|timed out' /tmp/humanoide-dev.log; do sleep 5; done
grep -E '\[http\] (-> |<- )(expect_screen|narrate)' /tmp/humanoide-dev.log
```

Expected: ≥1 `expect_screen` call per step that has milestones added; the JFrog runbook will get five.

### 10.3 Manual smoke checklist

1. With the updated JFrog runbook, watch the demo end-to-end on Zoom-share.
2. For every step that has an `expect` block, confirm the caption appears at the same instant the screen lands — no visible lag, no premature caption.
3. Confirm free-form `narrate` lines during long actions describe what is currently visible (e.g., "typing the admin username now") and never name a state that has not happened yet.
4. Force a timeout (point `expect` at a non-existent selector) and confirm the agent narrates the recovery in plain English instead of silently retrying.

## 11. Rollout

Backward-compatible by design: `expect` blocks are opt-in per step. The existing JFrog runbook keeps working without changes until we add expects to it.

### 11.1 Authoring rule for bound say blocks

The say content **must describe the state at the bound transition**, not an upcoming action. If today's say block reads "I'm about to do X" but the bound expect is "X is finished", the say will fire at the wrong time — audience hears "about to do X" when the screen already shows X is done.

When the existing say block describes an upcoming action followed by a result, split it: bind the "about to" half to a *pre-action* observable (e.g. login form visible) using `on_timeout: skip_say`, and bind the "we now see" half to a *post-action* observable. The free-form `narrate` line bridges the action itself.

### 11.2 Recommended milestone placements for the JFrog runbook

Six expects cover the high-stakes desync surface. Two of these (Step 2 and Step 9) are *splits* of today's monolithic say block — the un-bound half is moved into a free-form `narrate` between the two expects.

| Step | Expect | Say binding (after split, if any) |
|---|---|---|
| 2 — Sign in as admin (pre) | `selector: input[name="username"]`, `on_timeout: skip_say` | "I'm typing the admin username and password the same way a real operator would..." |
| 2 — Sign in as admin (post) | `selector: button[data-cy="toggleMenuButton-administration"]` | (free-narrate covers the wait; no second say block needed unless the author adds one) |
| 4 — Drill into Access Tokens | `selector: button[data-cy="generateAdminTokenBtn"]` | "Access tokens are JFrog's first-class way to talk to the platform programmatically..." |
| 5 — Generate admin token | `selector: p[data-cy="scopedToken"]` | "JFrog generates the token right here in the browser..." |
| 9 — Launch MCP Inspector | `terminal_pattern: INSPECTOR_READY` | "The MCP Inspector is now reachable on port 6274..." (rewritten to describe the post-ready state) |
| 12 — OAuth handshake | `text: Tools` *or* `text: Connected` | "This is the moment the demo exists for..." |
| 13 — Browse the tool list | `selector: [data-testid*="tool"]` | "Every name in that list is a capability Wingman MCP is exposing..." |

The original Step 9 say block (which describes the upcoming launch) becomes a free-form `narrate` at the start of the step, citing the snapshot to confirm the terminal is the current surface.

## 12. Files touched (summary)

**Modify:**

- `src/main/runbook/parser.ts` — third block kind, Zod schema for `expect`, `boundToExpect` precompute.
- `src/main/runbook/types.ts` — `Block` union + `ExpectSpec` type re-exported from shared.
- `src/main/agent/prompts.ts` — rule 1 amendment, rule 8 rewrite, new bound-say rule, `expect_screen` in tool catalog, runbook renderer emits expect blocks.
- `src/main/mcp/context.ts` — `screen: ScreenService` on `ToolContext`.
- `src/main/mcp/registry.ts` — register `expect_screen`.
- `src/main/mcp/tools/browser.ts`, `terminal.ts`, `surface.ts` — attach `screen` snapshot to successful return values.
- `src/main/surfaces/browser.ts` — `did-finish-load` handler also injects `window.__humanoideSnapshot()`.
- `src/main/surfaces/terminal.ts` — expose pty buffer tail + geometry to `ScreenService`.
- `src/main/tts/service.ts` — `MAX_TRACKED_UTTERANCES` 8 → 2.
- `src/main/index.ts` — instantiate `ScreenService`, pass into context.
- `runbooks/example-jfrog-wingman-onboard.md` — add the `expect` blocks and apply the say-block splits per §11.2.

**Add:**

- `src/main/surfaces/screen.ts` — `ScreenService` interface + implementation.
- `src/main/mcp/tools/expect-screen.ts` — the new tool.
- `tests/runbook-parser-expect.test.ts`
- `tests/expect-screen-tool.test.ts`
- `tests/screen-snapshot-attach.test.ts`

## 13. Out of scope

- Continuous mutation observers / streaming screen state. Polling at 150 ms is sufficient for human-paced demos.
- Secondary vision-model side channel. Auto-attached structured snapshots remove the need.
- New IPC channels. Caption uses the existing `NarrationCaption`.
- TTS audio caption-lock at the audio-start moment (not the speak-call moment). The current design fires caption + TTS in the same handler tick after the expectation resolves; deeper audio-start sync is a separate ticket if it ever shows up.
- Milestones below step granularity (intra-step beats). The user picked step-level only.
- Reintroducing MCP/stdio transports, vision models, or any feature beyond what is enumerated here.

## 14. Acceptance criteria

1. `pnpm typecheck` clean.
2. All existing tests pass; ≥3 new tests cover parser, tool, and snapshot attach.
3. `HUMANOIDE_AUTOSTART=1 pnpm dev` reaches `end_demo` with the updated JFrog runbook.
4. In the integration log, every step that has an `expect` block shows a matching `expect_screen` tool call.
5. Manual smoke (section 10.3) confirms captions land at the same instant as their bound screen transition for all five JFrog milestones.
6. Free-form `narrate` lines during the demo describe currently-visible state — no captions that contradict the snapshot.

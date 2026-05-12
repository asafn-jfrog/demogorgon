# Narration ↔ Viewport Sync Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Eliminate structural desync between the agent's narration and the Viewport by (a) auto-attaching a structured `screen` snapshot to every viewport-affecting tool return and (b) introducing a runbook `expect` block that binds a `say` to an observable screen transition via a new `expect_screen` tool.

**Architecture:** Add `ScreenService` in the main process. Each surface controller owns its own snapshot capture (`BrowserController.captureBrowserSnapshot`, `TerminalController.captureTerminalSnapshot`). `ScreenService` composes them, knows the current surface, and runs the `expect()` poll loop. `expect_screen` is a new tool that wraps the wait and atomically fires caption + TTS on a match. Existing viewport-affecting tools return `screen` snapshots in their result envelope. The runbook parser learns a third block kind (`expect`) that binds the next `say` block.

**Tech Stack:** TypeScript 5.5, Electron 32 (main process), Vitest 2.1, Zod 3.23, node-pty 1.0, gray-matter 4.0.

**Spec:** `docs/superpowers/specs/2026-05-12-narration-sync-design.md`

**Branch:** `feature/narration-viewport-sync` (already created and contains the spec commit `d2f18c4`).

**Commit-message convention:** lowercase `type(scope): subject` (e.g. `feat(screen): ...`, `test(parser): ...`, `fix(tts): ...`). Do NOT include `Co-Authored-By` trailers — the project disables them globally and recent commits don't carry them.

---

## File Structure

| File | Status | Responsibility |
|---|---|---|
| `src/shared/types.ts` | Modify | Widen `RunbookBlock` union (+ `expect`); add `ExpectSpec`, `ScreenSnapshot`. |
| `src/main/runbook/parser.ts` | Modify | Parse `expect` fenced blocks; precompute `boundToExpect` on `say`. |
| `src/main/surfaces/browser.ts` | Modify | Inject `window.__humanoideSnapshot()` on `did-finish-load`; add `captureBrowserSnapshot()` method. |
| `src/main/surfaces/terminal.ts` | Modify | Maintain rolling tail buffer (~40 lines ANSI-stripped); track cols/rows; add `captureTerminalSnapshot()` method. |
| `src/main/surfaces/screen.ts` | Create | `ScreenService` — compose surface snapshots, run `expect()` poll loop. |
| `src/main/mcp/tools/expect-screen.ts` | Create | The `expect_screen` tool: wait → atomic caption + TTS. |
| `src/main/mcp/context.ts` | Modify | Add `screen: ScreenService` to `ToolContext`. |
| `src/main/mcp/tools/browser.ts` | Modify | Attach `screen` snapshot to every successful return. |
| `src/main/mcp/tools/terminal.ts` | Modify | Attach `screen` snapshot to every successful return. |
| `src/main/mcp/tools/surface.ts` | Modify | Attach `screen` snapshot to return. |
| `src/main/tts/service.ts` | Modify | Lower `MAX_TRACKED_UTTERANCES` from 8 to 2. |
| `src/main/agent/prompts.ts` | Modify | Tool catalog `expect_screen`, rule 1 amendment, new bound-say rule, rule 8 rewrite, runbook renderer emits expect blocks. |
| `src/main/index.ts` | Modify | Instantiate `ScreenService`, register `expect_screen`, pass into `ToolContext`. |
| `runbooks/example-jfrog-wingman-onboard.md` | Modify | Apply milestones per spec §11.2. |
| `tests/runbook-parser-expect.test.ts` | Create | Parser coverage for `expect` block + binding. |
| `tests/screen-service.test.ts` | Create | `snapshot()` and `expect()` against fake surface sources. |
| `tests/expect-screen-tool.test.ts` | Create | Match / timeout-recover / timeout-skip / timeout-fail paths. |
| `tests/screen-snapshot-attach.test.ts` | Create | Every viewport-affecting tool returns a `screen` field. |
| `tests/agent-prompt-expect.test.ts` | Create | Preamble + runbook renderer cover `expect`. |
| `tests/tts-queue-depth.test.ts` | Create | TTS queue caps at 2. |

---

### Task 1: Shared types — `RunbookBlock` widening, `ExpectSpec`, `ScreenSnapshot`

**Files:**
- Modify: `src/shared/types.ts`

- [ ] **Step 1: Edit `src/shared/types.ts` to add the new types**

Replace the existing `RunbookBlock` export and add the new types. Final state of the relevant section:

```ts
export interface ExpectSpec {
  selector?: string;
  text?: string;
  url_includes?: string;
  terminal_pattern?: string;
  timeout_ms?: number;
  on_timeout?: 'narrate_recovery' | 'skip_say' | 'fail_step';
}

export type RunbookBlock =
  | { kind: 'instruction'; stepIndex: number; text: string }
  | { kind: 'say'; stepIndex: number; text: string; boundToExpect: boolean }
  | { kind: 'expect'; stepIndex: number; spec: ExpectSpec };

export interface ScreenSnapshotBrowser {
  url: string;
  title: string;
  visible_text: string;
  interactive: Array<{
    role: 'button' | 'link' | 'input' | 'select';
    label: string;
    selector: string;
  }>;
}

export interface ScreenSnapshotTerminal {
  cols: number;
  rows: number;
  cursor: { row: number; col: number };
  tail: string;
  last_line: string;
}

export interface ScreenSnapshot {
  surface: Surface;
  at: number;
  browser?: ScreenSnapshotBrowser;
  terminal?: ScreenSnapshotTerminal;
}
```

- [ ] **Step 2: Run typecheck — expect failures across parser, ToolContext, narrate tool**

Run: `pnpm typecheck`
Expected: errors in `src/main/runbook/parser.ts` (missing `boundToExpect` on say blocks). These will be fixed in Task 2. Do not block on them.

- [ ] **Step 3: Commit**

```bash
git add src/shared/types.ts
git commit -m "feat(types): widen RunbookBlock with expect, add ExpectSpec and ScreenSnapshot"
```

---

### Task 2: Runbook parser — `expect` block + `boundToExpect`

**Files:**
- Modify: `src/main/runbook/parser.ts`
- Create: `tests/runbook-parser-expect.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `tests/runbook-parser-expect.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { parseRunbook } from '../src/main/runbook/parser';

const BOUND = `---
id: t
title: T
surface: browser
---

## Step 1 — One
\`\`\`expect
selector: 'button#go'
timeout_ms: 5000
\`\`\`

\`\`\`say
Welcome.
\`\`\`

Click the button.
`;

const ORPHAN = `---
id: t
title: T
surface: browser
---

## Step 1 — Orphan
\`\`\`expect
selector: 'button#go'
\`\`\`

Click first.

\`\`\`say
Now this fires un-bound.
\`\`\`
`;

const LEGACY = `---
id: t
title: T
surface: browser
---

## Step 1 — Legacy
\`\`\`say
No expect here.
\`\`\`

Do the thing.
`;

describe('parseRunbook — expect blocks', () => {
  it('binds a say immediately following an expect', () => {
    const r = parseRunbook(BOUND);
    const blocks = r.steps[0]!.blocks;
    expect(blocks[0]).toMatchObject({ kind: 'expect' });
    expect((blocks[0] as { spec: { selector: string } }).spec.selector).toBe('button#go');
    expect((blocks[0] as { spec: { timeout_ms: number } }).spec.timeout_ms).toBe(5000);
    expect(blocks[1]).toMatchObject({ kind: 'say', boundToExpect: true });
  });

  it('does not bind a say when an instruction sits between expect and say', () => {
    const r = parseRunbook(ORPHAN);
    const blocks = r.steps[0]!.blocks;
    const sayBlock = blocks.find(b => b.kind === 'say')!;
    expect(sayBlock).toMatchObject({ kind: 'say', boundToExpect: false });
  });

  it('legacy runbook (no expect blocks) parses with boundToExpect=false on all says', () => {
    const r = parseRunbook(LEGACY);
    const sayBlock = r.steps[0]!.blocks.find(b => b.kind === 'say')!;
    expect(sayBlock).toMatchObject({ kind: 'say', boundToExpect: false });
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `pnpm test -- runbook-parser-expect`
Expected: FAIL — parser doesn't know `expect` blocks; existing `say` blocks lack `boundToExpect`.

- [ ] **Step 3: Update parser**

Replace `src/main/runbook/parser.ts` with:

```ts
import matter from 'gray-matter';
import { z } from 'zod';
import { SURFACES } from '../../shared/types';
import type { ParsedRunbook, RunbookBlock, RunbookFrontmatter, ExpectSpec } from './types';

const RunbookFrontmatterSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  surface: z.enum(SURFACES),
  start_url: z.string().optional(),
  start_command: z.string().optional(),
  variables: z.record(z.string()).optional(),
  duration: z.string().optional(),
  pacing: z.enum(['human', 'fast']).optional(),
});

const ExpectSpecSchema = z.object({
  selector: z.string().optional(),
  text: z.string().optional(),
  url_includes: z.string().optional(),
  terminal_pattern: z.string().optional(),
  timeout_ms: z.number().int().positive().optional(),
  on_timeout: z.enum(['narrate_recovery', 'skip_say', 'fail_step']).optional(),
}).refine(
  v => !!(v.selector || v.text || v.url_includes || v.terminal_pattern),
  { message: 'expect block requires at least one of selector/text/url_includes/terminal_pattern' },
);

// Parses YAML-ish body of an ```expect fence. Uses gray-matter's loader on a
// synthetic frontmatter document so we don't add another YAML dependency.
function parseExpectBody(body: string): ExpectSpec {
  const parsed = matter(`---\n${body}\n---\n`).data;
  return ExpectSpecSchema.parse(parsed) as ExpectSpec;
}

export function parseRunbook(
  source: string,
  overrides: Record<string, string> = {},
): ParsedRunbook {
  const { data, content } = matter(source);
  const frontmatter = RunbookFrontmatterSchema.parse(data) as RunbookFrontmatter;
  const resolvedVariables: Record<string, string> = {
    ...(frontmatter.variables ?? {}),
    ...overrides,
  };

  const sections = splitBySteps(content);
  const steps = sections.map((sec, i) => ({
    index: i,
    title: sec.title,
    blocks: parseBlocks(sec.body, i, resolvedVariables),
  }));

  return { frontmatter, steps, resolvedVariables };
}

function splitBySteps(body: string): Array<{ title: string; body: string }> {
  const lines = body.split('\n');
  const out: Array<{ title: string; body: string }> = [];
  let current: { title: string; body: string[] } | null = null;
  for (const line of lines) {
    const m = line.match(/^##\s+Step\s+\d+\s*[—-]\s*(.+?)\s*$/);
    if (m) {
      if (current) out.push({ title: current.title, body: current.body.join('\n') });
      current = { title: m[1]!, body: [] };
    } else if (current) {
      current.body.push(line);
    }
  }
  if (current) out.push({ title: current.title, body: current.body.join('\n') });
  return out;
}

interface RawBlock { kind: 'instruction' | 'say' | 'expect'; raw: string; start: number; end: number; }

function parseBlocks(
  body: string,
  stepIndex: number,
  vars: Record<string, string>,
): RunbookBlock[] {
  const raw: RawBlock[] = [];
  const fenceRe = /```(say|expect)\s*\n([\s\S]*?)\n?```/g;
  let lastIndex = 0;
  for (const match of body.matchAll(fenceRe)) {
    const before = body.slice(lastIndex, match.index).trim();
    if (before) raw.push({ kind: 'instruction', raw: before, start: lastIndex, end: match.index ?? 0 });
    const kind = match[1] === 'expect' ? 'expect' : 'say';
    raw.push({ kind, raw: match[2]!.trim(), start: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
    lastIndex = (match.index ?? 0) + match[0].length;
  }
  const tail = body.slice(lastIndex).trim();
  if (tail) raw.push({ kind: 'instruction', raw: tail, start: lastIndex, end: body.length });

  const blocks: RunbookBlock[] = [];
  for (let i = 0; i < raw.length; i++) {
    const b = raw[i]!;
    if (b.kind === 'instruction') {
      blocks.push({ kind: 'instruction', stepIndex, text: substitute(b.raw, vars) });
    } else if (b.kind === 'expect') {
      blocks.push({ kind: 'expect', stepIndex, spec: parseExpectBody(b.raw) });
    } else {
      // say
      const prev = raw[i - 1];
      const boundToExpect = !!prev && prev.kind === 'expect';
      const sayText = substitute(b.raw, vars);
      if (sayText) blocks.push({ kind: 'say', stepIndex, text: sayText, boundToExpect });
    }
  }
  return blocks;
}

function substitute(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (_, key) => vars[key] ?? `{{${key}}}`);
}
```

- [ ] **Step 4: Re-export `ExpectSpec` from `src/main/runbook/types.ts`**

Modify `src/main/runbook/types.ts`:

```ts
export type {
  RunbookBlock,
  RunbookFrontmatter,
  ParsedRunbook,
  Surface,
  ExpectSpec,
} from '../../shared/types';
```

- [ ] **Step 5: Run tests to verify they pass + full suite**

Run: `pnpm test -- runbook-parser-expect`
Expected: PASS, all three.

Run: `pnpm test`
Expected: existing `runbook-parser.test.ts` keeps passing (the legacy say blocks now carry `boundToExpect: false`, which `toMatchObject({ kind: 'say' })` tolerates).

- [ ] **Step 6: Typecheck**

Run: `pnpm typecheck`
Expected: clean. The parser change satisfies the widened `RunbookBlock` from Task 1.

- [ ] **Step 7: Commit**

```bash
git add src/main/runbook/parser.ts src/main/runbook/types.ts tests/runbook-parser-expect.test.ts
git commit -m "feat(runbook): parse expect blocks and precompute boundToExpect on say"
```

---

### Task 3: Browser snapshot — inject `__humanoideSnapshot` + `captureBrowserSnapshot()`

**Files:**
- Modify: `src/main/surfaces/browser.ts`

This task has no new unit test — the executeJavaScript path requires a live BrowserView and is covered by the integration smoke (Task 11). The `ScreenService` test in Task 5 covers `captureBrowserSnapshot()` via a fake.

- [ ] **Step 1: Extend `injectCursorOverlay()` to also expose `__humanoideSnapshot`**

In `src/main/surfaces/browser.ts`, replace the body of `injectCursorOverlay()` with:

```ts
async injectCursorOverlay(): Promise<void> {
  if (!this.view) throw new Error('Browser surface not attached');
  const js = `
    (function() {
      if (!window.__humanoideCursor || !document.documentElement.contains(window.__humanoideCursor)) {
        const el = document.createElement('div');
        el.id = '__humanoide_cursor';
        Object.assign(el.style, {
          position: 'fixed', width: '44px', height: '44px', pointerEvents: 'none',
          zIndex: '2147483647', transform: 'translate(-22px, -22px)',
          left: '0px', top: '0px',
        });
        el.innerHTML = ''
          + '<div style="position:absolute;inset:0;border-radius:50%;'
          +   'background:radial-gradient(circle, rgba(91,141,239,1) 0%, rgba(91,141,239,0.35) 55%, transparent 70%);"></div>'
          + '<div style="position:absolute;inset:0;border-radius:50%;'
          +   'border:2px solid rgba(91,141,239,0.8);'
          +   'animation: __humanoide_pulse 1.4s ease-out infinite;"></div>'
          + '<style>@keyframes __humanoide_pulse {'
          +   '0% { transform: scale(0.6); opacity: 0.9; }'
          +   '100% { transform: scale(1.6); opacity: 0; }'
          + '}</style>';
        document.documentElement.appendChild(el);
        window.__humanoideCursor = el;
        window.__humanoideCursorMove = (x, y) => { el.style.left = x + 'px'; el.style.top = y + 'px'; };
      }
      if (!window.__humanoideSnapshot) {
        window.__humanoideSnapshot = function() {
          const seen = document.querySelectorAll(
            'button, a[href], input, select, [role="button"], [role="link"]'
          );
          const interactive = [];
          for (let i = 0; i < seen.length && interactive.length < 20; i++) {
            const el = seen[i];
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0 || r.top >= innerHeight || r.bottom <= 0) continue;
            const tag = el.tagName;
            const role = tag === 'A' ? 'link'
                       : tag === 'INPUT' ? 'input'
                       : tag === 'SELECT' ? 'select'
                       : 'button';
            const labelRaw = el.getAttribute('aria-label') || el.innerText || el.value || '';
            const cy = el.getAttribute('data-cy');
            const selector = cy ? '[data-cy="' + cy + '"]' : (el.id ? '#' + el.id : '');
            interactive.push({ role: role, label: String(labelRaw).trim().slice(0, 60), selector: selector });
          }
          return {
            url: location.href,
            title: document.title,
            visible_text: (document.body && document.body.innerText || '').slice(0, 800),
            interactive: interactive,
          };
        };
      }
    })();
  `;
  await this.view.webContents.executeJavaScript(js, true);
}
```

- [ ] **Step 2: Add `captureBrowserSnapshot()` method to `BrowserController`**

Add after `injectCursorOverlay()`:

```ts
async captureBrowserSnapshot(): Promise<import('../../shared/types').ScreenSnapshotBrowser | null> {
  if (!this.view) return null;
  try {
    const json = await this.view.webContents.executeJavaScript(
      'JSON.stringify(window.__humanoideSnapshot ? window.__humanoideSnapshot() : null)',
      true,
    );
    if (typeof json !== 'string' || json === 'null') return null;
    return JSON.parse(json) as import('../../shared/types').ScreenSnapshotBrowser;
  } catch {
    return null;
  }
}
```

- [ ] **Step 3: Typecheck**

Run: `pnpm typecheck`
Expected: clean.

- [ ] **Step 4: Commit**

```bash
git add src/main/surfaces/browser.ts
git commit -m "feat(browser): inject __humanoideSnapshot and add captureBrowserSnapshot()"
```

---

### Task 4: Terminal snapshot — rolling tail buffer + `captureTerminalSnapshot()`

**Files:**
- Modify: `src/main/surfaces/terminal.ts`
- Create: `tests/terminal-snapshot.test.ts`

- [ ] **Step 1: Write failing test**

Create `tests/terminal-snapshot.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { TerminalController } from '../src/main/surfaces/terminal';

describe('TerminalController.captureTerminalSnapshot', () => {
  it('returns null when pty has not started', () => {
    const t = new TerminalController();
    expect(t.captureTerminalSnapshot()).toBeNull();
  });

  it('tail reflects recent ANSI-stripped data after start + ingest', () => {
    const t = new TerminalController();
    t.start({ onData: () => {} });
    // Inject synthetic pty data through the private path used by the real
    // node-pty onData handler. ingestForTest is a test seam added on the
    // controller; see implementation step.
    (t as unknown as { ingestForTest: (s: string) => void }).ingestForTest(
      '\x1b[32mhello\x1b[0m world\r\nsecond line\r\n',
    );
    const snap = t.captureTerminalSnapshot()!;
    expect(snap).not.toBeNull();
    expect(snap.tail).toContain('hello world');
    expect(snap.tail).toContain('second line');
    expect(snap.tail).not.toContain('\x1b');
    expect(snap.last_line).toBe('second line');
    expect(snap.cols).toBeGreaterThan(0);
    expect(snap.rows).toBeGreaterThan(0);
    t.kill();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- terminal-snapshot`
Expected: FAIL — `captureTerminalSnapshot` and `ingestForTest` don't exist.

- [ ] **Step 3: Update `TerminalController`**

Replace `src/main/surfaces/terminal.ts` with:

```ts
import { spawn, type IPty } from 'node-pty';
import type { ScreenSnapshotTerminal } from '../../shared/types';

export interface TerminalControllerOptions {
  shell?: string;
  cwd?: string;
  cols?: number;
  rows?: number;
  onData: (chunk: string) => void;
  onExit?: (code: number) => void;
}

const TAIL_MAX_LINES = 40;
// Matches CSI escapes (ESC [ ... letter) and the lone ESC sequences we see
// from common shells. Sufficient for tail extraction; do NOT use this output
// to render — it's narration ground truth, not display.
const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][\s\S]*?(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

function cleanEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

function stripAnsi(s: string): string {
  return s.replace(ANSI_RE, '');
}

export class TerminalController {
  private pty: IPty | null = null;
  private sinks = new Set<(chunk: string) => void>();
  private tailLines: string[] = [''];   // current line is tailLines[last]
  private cols = 0;
  private rows = 0;

  start(opts: TerminalControllerOptions): void {
    if (this.pty) return;
    const shell = opts.shell ?? process.env['SHELL'] ?? '/bin/zsh';
    this.cols = opts.cols ?? 200;
    this.rows = opts.rows ?? 50;
    this.pty = spawn(shell, [], {
      name: 'xterm-color',
      cols: this.cols,
      rows: this.rows,
      cwd: opts.cwd ?? process.env['HOME'] ?? process.cwd(),
      env: cleanEnv(),
    });
    this.pty.onData(chunk => {
      this.ingest(chunk);
      opts.onData(chunk);
      for (const sink of this.sinks) sink(chunk);
    });
    const onExit = opts.onExit;
    if (onExit) this.pty.onExit(({ exitCode }) => onExit(exitCode));
  }

  addSink(fn: (chunk: string) => void): () => void {
    this.sinks.add(fn);
    return () => {
      this.sinks.delete(fn);
    };
  }

  write(chunk: string): void {
    this.pty?.write(chunk);
  }

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    this.pty?.resize(cols, rows);
  }

  kill(): void {
    this.pty?.kill();
    this.pty = null;
  }

  captureTerminalSnapshot(): ScreenSnapshotTerminal | null {
    if (!this.pty && this.tailLines.length === 1 && this.tailLines[0] === '') return null;
    const tailJoined = this.tailLines.join('\n');
    const last = this.tailLines[this.tailLines.length - 1] ?? '';
    return {
      cols: this.cols || 0,
      rows: this.rows || 0,
      cursor: { row: this.tailLines.length - 1, col: last.length },
      tail: tailJoined,
      last_line: last,
    };
  }

  private ingest(chunk: string): void {
    // Normalize line endings: CRLF and bare CR both terminate the current
    // line. We keep ANSI-stripped data only for snapshot purposes.
    const cleaned = stripAnsi(chunk).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (!cleaned) return;
    const parts = cleaned.split('\n');
    for (let i = 0; i < parts.length; i++) {
      const piece = parts[i]!;
      const lastIdx = this.tailLines.length - 1;
      this.tailLines[lastIdx] = (this.tailLines[lastIdx] ?? '') + piece;
      const hasMore = i < parts.length - 1;
      if (hasMore) this.tailLines.push('');
    }
    while (this.tailLines.length > TAIL_MAX_LINES) this.tailLines.shift();
  }

  // Test seam — the real pty path calls `ingest` from its `onData` callback.
  // Tests use this to drive the tail buffer without spawning a shell.
  ingestForTest(chunk: string): void {
    this.ingest(chunk);
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test -- terminal-snapshot`
Expected: PASS — both cases.

- [ ] **Step 5: Run full suite**

Run: `pnpm test`
Expected: no regression. The new `ingest` runs on every `onData`, but the existing tests don't depend on tailLines state.

- [ ] **Step 6: Typecheck**

Run: `pnpm typecheck`
Expected: clean.

- [ ] **Step 7: Commit**

```bash
git add src/main/surfaces/terminal.ts tests/terminal-snapshot.test.ts
git commit -m "feat(terminal): rolling tail buffer and captureTerminalSnapshot()"
```

---

### Task 5: ScreenService — compose surface snapshots + `expect()` poll loop

**Files:**
- Create: `src/main/surfaces/screen.ts`
- Create: `tests/screen-service.test.ts`

- [ ] **Step 1: Write failing test**

Create `tests/screen-service.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';
import { ScreenService } from '../src/main/surfaces/screen';
import type { ScreenSnapshotBrowser, ScreenSnapshotTerminal } from '../src/shared/types';

function makeBrowserSource(state: { url?: string; visible_text?: string; selector_present?: string }) {
  const snap: ScreenSnapshotBrowser = {
    url: state.url ?? 'about:blank',
    title: 't',
    visible_text: state.visible_text ?? '',
    interactive: state.selector_present
      ? [{ role: 'button', label: 'go', selector: state.selector_present }]
      : [],
  };
  return {
    captureBrowserSnapshot: vi.fn().mockResolvedValue(snap),
    matchesSelector: (sel: string) => snap.interactive.some(i => i.selector === sel),
  };
}

function makeTerminalSource(initialTail: string) {
  let tail = initialTail;
  const snap = (): ScreenSnapshotTerminal => ({
    cols: 80, rows: 24, cursor: { row: 0, col: 0 }, tail, last_line: tail.split('\n').pop() ?? '',
  });
  return {
    captureTerminalSnapshot: vi.fn(() => snap()),
    push: (s: string) => { tail = (tail + '\n' + s).split('\n').slice(-40).join('\n'); },
  };
}

describe('ScreenService.snapshot', () => {
  it('returns the current surface snapshot only', async () => {
    const browser = makeBrowserSource({ url: 'https://x/y', visible_text: 'hi' });
    const terminal = makeTerminalSource('');
    const svc = new ScreenService({
      captureBrowserSnapshot: () => browser.captureBrowserSnapshot(),
      captureTerminalSnapshot: () => terminal.captureTerminalSnapshot(),
      getCurrentSurface: () => 'browser',
      pollIntervalMs: 5,
    });
    const snap = await svc.snapshot();
    expect(snap.surface).toBe('browser');
    expect(snap.browser?.url).toBe('https://x/y');
    expect(snap.terminal).toBeUndefined();
  });
});

describe('ScreenService.expect', () => {
  it('resolves ok when selector appears within timeout', async () => {
    let present = false;
    const svc = new ScreenService({
      captureBrowserSnapshot: async () => ({
        url: 'about:blank', title: '', visible_text: '',
        interactive: present ? [{ role: 'button', label: 'g', selector: '#go' }] : [],
      }),
      captureTerminalSnapshot: () => null,
      getCurrentSurface: () => 'browser',
      pollIntervalMs: 5,
    });
    setTimeout(() => { present = true; }, 20);
    const r = await svc.expect({ selector: '#go', timeout_ms: 200 });
    expect(r.ok).toBe(true);
    expect(r.screen.surface).toBe('browser');
  });

  it('matches by text against visible_text', async () => {
    let text = '';
    const svc = new ScreenService({
      captureBrowserSnapshot: async () => ({
        url: 'about:blank', title: '', visible_text: text, interactive: [],
      }),
      captureTerminalSnapshot: () => null,
      getCurrentSurface: () => 'browser',
      pollIntervalMs: 5,
    });
    setTimeout(() => { text = 'Connected to server'; }, 15);
    const r = await svc.expect({ text: 'connected', timeout_ms: 200 });
    expect(r.ok).toBe(true);
  });

  it('matches by url_includes', async () => {
    let url = 'https://login.example.com/';
    const svc = new ScreenService({
      captureBrowserSnapshot: async () => ({
        url, title: '', visible_text: '', interactive: [],
      }),
      captureTerminalSnapshot: () => null,
      getCurrentSurface: () => 'browser',
      pollIntervalMs: 5,
    });
    setTimeout(() => { url = 'https://app.example.com/inbox'; }, 15);
    const r = await svc.expect({ url_includes: '/inbox', timeout_ms: 200 });
    expect(r.ok).toBe(true);
  });

  it('matches by terminal_pattern against tail', async () => {
    let tail = 'starting';
    const svc = new ScreenService({
      captureBrowserSnapshot: async () => null,
      captureTerminalSnapshot: () => ({
        cols: 80, rows: 24, cursor: { row: 0, col: 0 },
        tail, last_line: tail.split('\n').pop() ?? '',
      }),
      getCurrentSurface: () => 'terminal',
      pollIntervalMs: 5,
    });
    setTimeout(() => { tail = 'starting\nINSPECTOR_READY'; }, 15);
    const r = await svc.expect({ terminal_pattern: 'INSPECTOR_READY', timeout_ms: 200 });
    expect(r.ok).toBe(true);
  });

  it('returns ok=false on timeout', async () => {
    const svc = new ScreenService({
      captureBrowserSnapshot: async () => ({
        url: 'about:blank', title: '', visible_text: '', interactive: [],
      }),
      captureTerminalSnapshot: () => null,
      getCurrentSurface: () => 'browser',
      pollIntervalMs: 5,
    });
    const r = await svc.expect({ selector: '#never', timeout_ms: 30 });
    expect(r.ok).toBe(false);
    expect(r.screen.surface).toBe('browser');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- screen-service`
Expected: FAIL — `ScreenService` does not exist.

- [ ] **Step 3: Create `src/main/surfaces/screen.ts`**

```ts
import type {
  ExpectSpec,
  ScreenSnapshot,
  ScreenSnapshotBrowser,
  ScreenSnapshotTerminal,
  Surface,
} from '../../shared/types';

export interface ScreenServiceOptions {
  captureBrowserSnapshot: () => Promise<ScreenSnapshotBrowser | null>;
  captureTerminalSnapshot: () => ScreenSnapshotTerminal | null;
  getCurrentSurface: () => Surface;
  pollIntervalMs?: number;
}

export interface ExpectResult {
  ok: boolean;
  screen: ScreenSnapshot;
}

export class ScreenService {
  private captureBrowserSnapshot: ScreenServiceOptions['captureBrowserSnapshot'];
  private captureTerminalSnapshot: ScreenServiceOptions['captureTerminalSnapshot'];
  private getCurrentSurface: ScreenServiceOptions['getCurrentSurface'];
  private pollIntervalMs: number;

  constructor(opts: ScreenServiceOptions) {
    this.captureBrowserSnapshot = opts.captureBrowserSnapshot;
    this.captureTerminalSnapshot = opts.captureTerminalSnapshot;
    this.getCurrentSurface = opts.getCurrentSurface;
    this.pollIntervalMs = opts.pollIntervalMs ?? 150;
  }

  async snapshot(): Promise<ScreenSnapshot> {
    const surface = this.getCurrentSurface();
    const at = Date.now();
    if (surface === 'browser') {
      const browser = await this.captureBrowserSnapshot();
      return browser ? { surface, at, browser } : { surface, at };
    }
    const terminal = this.captureTerminalSnapshot();
    return terminal ? { surface, at, terminal } : { surface, at };
  }

  async expect(spec: ExpectSpec): Promise<ExpectResult> {
    const timeout = spec.timeout_ms ?? 8000;
    const deadline = Date.now() + timeout;
    let lastSnapshot: ScreenSnapshot = await this.snapshot();
    while (true) {
      if (this.matches(spec, lastSnapshot)) return { ok: true, screen: lastSnapshot };
      if (Date.now() > deadline) return { ok: false, screen: lastSnapshot };
      await new Promise(r => setTimeout(r, this.pollIntervalMs));
      lastSnapshot = await this.snapshot();
    }
  }

  private matches(spec: ExpectSpec, snap: ScreenSnapshot): boolean {
    if (spec.terminal_pattern) {
      const tail = snap.terminal?.tail ?? '';
      if (new RegExp(spec.terminal_pattern).test(tail)) return true;
      return false;
    }
    const b = snap.browser;
    if (!b) return false;
    if (spec.url_includes && !b.url.includes(spec.url_includes)) return false;
    if (spec.text) {
      if (!b.visible_text.toLowerCase().includes(spec.text.toLowerCase())) return false;
    }
    if (spec.selector) {
      const has = b.interactive.some(i => i.selector === spec.selector);
      if (!has) return false;
    }
    if (!spec.url_includes && !spec.text && !spec.selector) return false;
    return true;
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test -- screen-service`
Expected: all six PASS.

- [ ] **Step 5: Typecheck**

Run: `pnpm typecheck`
Expected: clean.

- [ ] **Step 6: Commit**

```bash
git add src/main/surfaces/screen.ts tests/screen-service.test.ts
git commit -m "feat(screen): ScreenService composes surface snapshots and runs expect() poll loop"
```

---

### Task 6: `expect_screen` tool — wait + atomic caption + TTS

**Files:**
- Create: `src/main/mcp/tools/expect-screen.ts`
- Create: `tests/expect-screen-tool.test.ts`
- Modify: `src/main/mcp/context.ts`

- [ ] **Step 1: Extend `ToolContext` with `screen: ScreenService`**

Modify `src/main/mcp/context.ts`:

```ts
import type { Performer } from '../performer/performer';
import type { DemoStateMachine } from '../performer/state';
import type { BrowserController } from '../surfaces/browser';
import type { TerminalController } from '../surfaces/terminal';
import type { ScreenService } from '../surfaces/screen';
import type { TtsService } from '../tts';

export interface ToolContext {
  performer: Performer;
  stateMachine: DemoStateMachine;
  browser: BrowserController;
  terminal: TerminalController;
  screen: ScreenService;
  sendToController: (channel: string, payload: unknown) => void;
  sendToViewport: (channel: string, payload: unknown) => void;
  sendToNarration: (channel: string, payload: unknown) => void;
  switchSurface: (s: 'terminal' | 'browser') => void;
  CHANNELS: Record<string, string>;
  sleep: (ms: number) => Promise<void>;
  tts: TtsService;
  nextUtteranceId: () => number;
}
```

- [ ] **Step 2: Write failing tests**

Create `tests/expect-screen-tool.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';
import { expectScreenTool } from '../src/main/mcp/tools/expect-screen';
import type { ToolContext } from '../src/main/mcp/context';
import { CHANNELS } from '../src/shared/ipc-contracts';

function makeCtx(screenExpect: (spec: any) => Promise<any>): ToolContext {
  return {
    performer: {} as any,
    stateMachine: {} as any,
    browser: {} as any,
    terminal: {} as any,
    screen: { snapshot: vi.fn(), expect: screenExpect } as any,
    sendToController: vi.fn(),
    sendToViewport: vi.fn(),
    sendToNarration: vi.fn(),
    switchSurface: vi.fn(),
    CHANNELS: CHANNELS as unknown as Record<string, string>,
    sleep: () => Promise.resolve(),
    tts: { speak: vi.fn(), pause: vi.fn(), resume: vi.fn(), stop: vi.fn(), disable: vi.fn(), warmup: vi.fn() } as any,
    nextUtteranceId: (() => { let n = 0; return () => ++n; })(),
  };
}

describe('expect_screen tool', () => {
  it('on match: fires caption + tts atomically and returns ok with screen', async () => {
    const screen = { surface: 'browser', at: 1, browser: { url: 'x', title: '', visible_text: '', interactive: [] } };
    const ctx = makeCtx(async () => ({ ok: true, screen }));
    const tool = expectScreenTool(ctx);

    const r = await tool.handler({ selector: '#go', say: 'hello world' });

    expect(ctx.sendToNarration).toHaveBeenCalledWith(
      CHANNELS.NarrationCaption,
      { text: 'hello world', verbatim: true },
    );
    expect((ctx.tts.speak as any)).toHaveBeenCalledWith(1, 'hello world');
    expect(r).toMatchObject({ ok: true, screen });
  });

  it('on timeout (narrate_recovery default): no dispatch, returns ok:false', async () => {
    const screen = { surface: 'browser', at: 1 };
    const ctx = makeCtx(async () => ({ ok: false, screen }));
    const tool = expectScreenTool(ctx);

    const r = await tool.handler({ selector: '#go', say: 'unused' });

    expect(ctx.sendToNarration).not.toHaveBeenCalled();
    expect((ctx.tts.speak as any)).not.toHaveBeenCalled();
    expect(r).toMatchObject({ ok: false, reason: 'timeout', screen });
    expect((r as any).skipped).toBeUndefined();
    expect((r as any).fail_step).toBeUndefined();
  });

  it('on timeout with skip_say: returns ok:false with skipped:true', async () => {
    const screen = { surface: 'browser', at: 1 };
    const ctx = makeCtx(async () => ({ ok: false, screen }));
    const tool = expectScreenTool(ctx);

    const r = await tool.handler({ selector: '#go', say: 'unused', on_timeout: 'skip_say' });

    expect(ctx.sendToNarration).not.toHaveBeenCalled();
    expect(r).toMatchObject({ ok: false, reason: 'timeout', skipped: true, screen });
  });

  it('on timeout with fail_step: returns ok:false with fail_step:true', async () => {
    const screen = { surface: 'terminal', at: 1 };
    const ctx = makeCtx(async () => ({ ok: false, screen }));
    const tool = expectScreenTool(ctx);

    const r = await tool.handler({ terminal_pattern: 'NEVER', say: 'unused', on_timeout: 'fail_step' });

    expect(r).toMatchObject({ ok: false, reason: 'timeout', fail_step: true, screen });
  });

  it('rejects input with no expectation fields', async () => {
    const ctx = makeCtx(async () => ({ ok: true, screen: {} }));
    const tool = expectScreenTool(ctx);
    await expect(
      tool.inputSchema.parseAsync({ say: 'x' }),
    ).rejects.toThrow();
  });
});
```

- [ ] **Step 3: Run test to verify it fails**

Run: `pnpm test -- expect-screen-tool`
Expected: FAIL — `expectScreenTool` does not exist.

- [ ] **Step 4: Create `src/main/mcp/tools/expect-screen.ts`**

```ts
import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

const ExpectScreenInputSchema = z.object({
  selector: z.string().optional(),
  text: z.string().optional(),
  url_includes: z.string().optional(),
  terminal_pattern: z.string().optional(),
  timeout_ms: z.number().int().positive().max(60000).default(8000),
  say: z.string().min(1),
  on_timeout: z.enum(['narrate_recovery', 'skip_say', 'fail_step']).default('narrate_recovery'),
}).refine(
  v => !!(v.selector || v.text || v.url_includes || v.terminal_pattern),
  { message: 'expect_screen requires at least one of selector/text/url_includes/terminal_pattern' },
);

type ExpectScreenInput = z.infer<typeof ExpectScreenInputSchema>;

function truncate(s: string, n = 60): string {
  return s.length > n ? s.slice(0, n) + '…' : s;
}

export function expectScreenTool(ctx: ToolContext): ToolDefinition {
  return {
    name: 'expect_screen',
    description:
      'Wait for an observable screen transition, then atomically fire the bound say caption + TTS when matched.',
    inputSchema: ExpectScreenInputSchema,
    handler: async (input: ExpectScreenInput) => {
      const observed = await ctx.screen.expect({
        selector: input.selector,
        text: input.text,
        url_includes: input.url_includes,
        terminal_pattern: input.terminal_pattern,
        timeout_ms: input.timeout_ms,
      });
      if (observed.ok) {
        const id = ctx.nextUtteranceId();
        ctx.sendToNarration(ctx.CHANNELS['NarrationCaption']!, { text: input.say, verbatim: true });
        ctx.sendToController(ctx.CHANNELS['SystemEvent']!, {
          text: `expect_screen → say("${truncate(input.say)}")`,
          level: 'tool',
        });
        ctx.tts.speak(id, input.say);
        return { ok: true, screen: observed.screen };
      }
      ctx.sendToController(ctx.CHANNELS['SystemEvent']!, {
        text: `expect_screen timed out (${input.on_timeout})`,
        level: 'tool',
      });
      if (input.on_timeout === 'skip_say') {
        return { ok: false, reason: 'timeout', skipped: true, screen: observed.screen };
      }
      if (input.on_timeout === 'fail_step') {
        return { ok: false, reason: 'timeout', fail_step: true, screen: observed.screen };
      }
      return { ok: false, reason: 'timeout', screen: observed.screen };
    },
  };
}
```

- [ ] **Step 5: Run test to verify it passes + full suite**

Run: `pnpm test -- expect-screen-tool`
Expected: all five PASS.

Run: `pnpm test`
Expected: no regressions. (Existing tests will lack `screen` on `ToolContext` mocks but only narrate-tool-tts.test.ts uses ToolContext casts via `{} as any` for the screen-related fields — should still pass.)

- [ ] **Step 6: Typecheck**

Run: `pnpm typecheck`
Expected: clean.

- [ ] **Step 7: Commit**

```bash
git add src/main/mcp/context.ts src/main/mcp/tools/expect-screen.ts tests/expect-screen-tool.test.ts
git commit -m "feat(tools): expect_screen waits then atomically fires caption + tts"
```

---

### Task 7: Auto-attach `screen` snapshot to viewport-affecting tool returns

**Files:**
- Modify: `src/main/mcp/tools/browser.ts`
- Modify: `src/main/mcp/tools/terminal.ts`
- Modify: `src/main/mcp/tools/surface.ts`
- Create: `tests/screen-snapshot-attach.test.ts`

- [ ] **Step 1: Write failing test**

Create `tests/screen-snapshot-attach.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';
import { browserTools } from '../src/main/mcp/tools/browser';
import { terminalTools } from '../src/main/mcp/tools/terminal';
import { surfaceTool } from '../src/main/mcp/tools/surface';
import type { ToolContext } from '../src/main/mcp/context';
import { CHANNELS } from '../src/shared/ipc-contracts';

const FAKE_SNAP = { surface: 'browser', at: 1, browser: { url: 'u', title: '', visible_text: '', interactive: [] } };

function makeCtx(): ToolContext {
  const performer = {
    browserClick: vi.fn().mockResolvedValue({ aborted: false }),
    browserType: vi.fn().mockResolvedValue({ aborted: false }),
    terminalType: vi.fn().mockResolvedValue({ aborted: false }),
  } as any;
  const browser = {
    goto: vi.fn().mockResolvedValue(undefined),
    injectCursorOverlay: vi.fn().mockResolvedValue(undefined),
    waitFor: vi.fn().mockResolvedValue(undefined),
    screenshot: vi.fn().mockResolvedValue(Buffer.from([1, 2, 3])),
    getWebContents: () => ({ executeJavaScript: vi.fn().mockResolvedValue('val') }) as any,
  } as any;
  const terminal = {
    write: vi.fn(),
    addSink: vi.fn(() => () => {}),
  } as any;
  return {
    performer, stateMachine: {} as any, browser, terminal,
    screen: { snapshot: vi.fn().mockResolvedValue(FAKE_SNAP), expect: vi.fn() } as any,
    sendToController: vi.fn(),
    sendToViewport: vi.fn(),
    sendToNarration: vi.fn(),
    switchSurface: vi.fn(),
    CHANNELS: CHANNELS as unknown as Record<string, string>,
    sleep: () => Promise.resolve(),
    tts: { speak: vi.fn(), pause: vi.fn(), resume: vi.fn(), stop: vi.fn(), disable: vi.fn(), warmup: vi.fn() } as any,
    nextUtteranceId: () => 1,
  };
}

describe('viewport-affecting tools attach a screen snapshot', () => {
  it('browser_goto, browser_click, browser_type, browser_wait, browser_screenshot, browser_eval', async () => {
    const ctx = makeCtx();
    const tools = browserTools(ctx);
    const byName = Object.fromEntries(tools.map(t => [t.name, t]));

    const r1 = await byName['browser_goto']!.handler({ url: 'https://x/' });
    const r2 = await byName['browser_click']!.handler({ selector: '#b' });
    const r3 = await byName['browser_type']!.handler({ selector: '#i', text: 'hi' });
    const r4 = await byName['browser_wait']!.handler({ selector: '#b', timeout_ms: 1000 });
    const r5 = await byName['browser_screenshot']!.handler({});
    const r6 = await byName['browser_eval']!.handler({ js: '1' });

    for (const r of [r1, r2, r3, r4, r5, r6]) {
      expect((r as any).screen).toEqual(FAKE_SNAP);
    }
  });

  it('switch_surface attaches a snapshot', async () => {
    const ctx = makeCtx();
    const tool = surfaceTool(ctx);
    const r = await tool.handler({ surface: 'browser' });
    expect((r as any).screen).toEqual(FAKE_SNAP);
  });

  it('terminal_type and terminal_send_keys (no wait) attach a snapshot', async () => {
    const ctx = makeCtx();
    const tools = terminalTools(ctx);
    const byName = Object.fromEntries(tools.map(t => [t.name, t]));

    const r1 = await byName['terminal_type']!.handler({ text: 'ls', with_enter: false });
    const r2 = await byName['terminal_send_keys']!.handler({ keys: 'x' });

    for (const r of [r1, r2]) {
      expect((r as any).screen).toEqual(FAKE_SNAP);
    }
  });
});
```

(Note: `terminal_run` and `terminal_send_keys` *with* `wait_for_pattern` are not covered by this unit test because their internal poll loop would otherwise need a richer fake; the snapshot attach in their success paths is exercised by the integration smoke. The implementation must still attach the snapshot.)

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- screen-snapshot-attach`
Expected: FAIL — none of the tools return a `screen` field today.

- [ ] **Step 3: Update `browserTools`**

Replace the body of each handler in `src/main/mcp/tools/browser.ts` to capture and attach the snapshot. Final state:

```ts
import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

const ClickInputSchema = z.union([
  z.object({ selector: z.string().min(1) }),
  z.object({ text: z.string().min(1) }),
]);
type ClickInput = z.infer<typeof ClickInputSchema>;

export function browserTools(ctx: ToolContext): ToolDefinition[] {
  return [
    {
      name: 'browser_goto',
      description: 'Navigate the embedded browser to a URL.',
      inputSchema: z.object({ url: z.string().url() }),
      handler: async ({ url }) => {
        await ctx.browser.goto(url);
        await ctx.browser.injectCursorOverlay();
        ctx.sendToController(ctx.CHANNELS['SystemEvent']!, { text: `browser_goto(${url})`, level: 'tool' });
        const screen = await ctx.screen.snapshot();
        return { ok: true, screen };
      },
    },
    {
      name: 'browser_click',
      description: 'Click an element by CSS selector or visible text. The cursor tweens to the target first.',
      inputSchema: ClickInputSchema,
      handler: async (input: ClickInput) => {
        const target: { selector?: string; text?: string } = {};
        if ('selector' in input) target.selector = input.selector;
        else target.text = input.text;
        const result = await ctx.performer.browserClick(target);
        ctx.sendToController(ctx.CHANNELS['SystemEvent']!, {
          text: `browser_click(${'selector' in input ? input.selector : input.text})`,
          level: 'tool',
        });
        const screen = await ctx.screen.snapshot();
        return { ok: !result.aborted, aborted: result.aborted, screen };
      },
    },
    {
      name: 'browser_type',
      description: 'Focus an input by CSS selector and type text character-by-character.',
      inputSchema: z.object({ selector: z.string().min(1), text: z.string() }),
      handler: async ({ selector, text }) => {
        const r = await ctx.performer.browserType(selector, text);
        ctx.sendToController(ctx.CHANNELS['SystemEvent']!, {
          text: `browser_type(${selector}, …${text.length} chars)`,
          level: 'tool',
        });
        const screen = await ctx.screen.snapshot();
        return { ok: !r.aborted, aborted: r.aborted, screen };
      },
    },
    {
      name: 'browser_wait',
      description: 'Wait until a selector exists or text is visible on the page.',
      inputSchema: z.object({
        selector: z.string().optional(),
        text: z.string().optional(),
        timeout_ms: z.number().int().min(100).max(60000).default(10000),
      }),
      handler: async ({ selector, text, timeout_ms }) => {
        if (!selector && !text) throw new Error('browser_wait requires selector or text');
        const cond: { selector?: string; text?: string } = {};
        if (selector) cond.selector = selector;
        if (text) cond.text = text;
        await ctx.browser.waitFor(cond, timeout_ms);
        const screen = await ctx.screen.snapshot();
        return { ok: true, screen };
      },
    },
    {
      name: 'browser_screenshot',
      description: 'Capture the current viewport as a PNG (returns base64).',
      inputSchema: z.object({}),
      handler: async () => {
        const buf = await ctx.browser.screenshot();
        const screen = await ctx.screen.snapshot();
        return { ok: true, png_base64: buf.toString('base64'), screen };
      },
    },
    {
      name: 'browser_eval',
      description: 'Evaluate a JavaScript expression in the page and return the result.',
      inputSchema: z.object({ js: z.string().min(1) }),
      handler: async ({ js }) => {
        const wc = ctx.browser.getWebContents();
        if (!wc) throw new Error('Browser surface not attached');
        const value: unknown = await wc.executeJavaScript(js, true);
        const screen = await ctx.screen.snapshot();
        return { ok: true, value, screen };
      },
    },
  ];
}
```

- [ ] **Step 4: Update `terminalTools`**

Modify `src/main/mcp/tools/terminal.ts` — capture a snapshot at every successful return and add it:

```ts
import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

const IDLE_QUIET_MS = 200;
const IDLE_MAX_WAIT_MS = 5000;
const POLL_MS = 60;

export function terminalTools(ctx: ToolContext): ToolDefinition[] {
  return [
    {
      name: 'terminal_run',
      description: 'Run a shell command. Optionally wait for a regex pattern in output before returning.',
      inputSchema: z.object({
        command: z.string().min(1),
        wait_for_pattern: z.string().optional(),
        timeout_ms: z.number().int().min(100).max(120000).default(20000),
      }),
      handler: async ({ command, wait_for_pattern, timeout_ms }) => {
        const buf: string[] = [];
        let lastChunkAt = Date.now();
        const off = ctx.terminal.addSink(chunk => {
          buf.push(chunk);
          lastChunkAt = Date.now();
        });
        try {
          const idleDeadline = Date.now() + IDLE_MAX_WAIT_MS;
          while (Date.now() < idleDeadline) {
            if (Date.now() - lastChunkAt >= IDLE_QUIET_MS) break;
            await ctx.sleep(POLL_MS);
          }

          const result = await ctx.performer.terminalType(command, true);
          if (result.aborted) {
            const screen = await ctx.screen.snapshot();
            return { ok: false, aborted: true, screen };
          }

          if (wait_for_pattern) {
            const pattern = new RegExp(wait_for_pattern);
            const patternDeadline = Date.now() + timeout_ms;
            while (true) {
              if (pattern.test(buf.join(''))) break;
              if (Date.now() > patternDeadline) {
                throw new Error('terminal_run: wait_for_pattern timed out');
              }
              await ctx.sleep(POLL_MS);
            }
          }

          ctx.sendToController(ctx.CHANNELS['SystemEvent']!, { text: `terminal_run(${command})`, level: 'tool' });
          const screen = await ctx.screen.snapshot();
          return { ok: true, screen };
        } finally {
          off();
        }
      },
    },
    {
      name: 'terminal_type',
      description: 'Type text into the active terminal (char-by-char). `with_enter: true` appends a carriage return.',
      inputSchema: z.object({ text: z.string(), with_enter: z.boolean().default(false) }),
      handler: async ({ text, with_enter }) => {
        const r = await ctx.performer.terminalType(text, with_enter);
        const screen = await ctx.screen.snapshot();
        return { ok: !r.aborted, aborted: r.aborted, screen };
      },
    },
    {
      name: 'terminal_send_keys',
      description: 'Send raw key sequences to the terminal (e.g. "\\u0003" for Ctrl-C). Optionally wait for a regex pattern in output before returning.',
      inputSchema: z.object({
        keys: z.string().min(1),
        wait_for_pattern: z.string().optional(),
        timeout_ms: z.number().int().min(100).max(120000).default(20000),
      }),
      handler: async ({ keys, wait_for_pattern, timeout_ms }) => {
        if (!wait_for_pattern) {
          ctx.terminal.write(keys);
          const screen = await ctx.screen.snapshot();
          return { ok: true, screen };
        }
        const buf: string[] = [];
        const off = ctx.terminal.addSink(chunk => buf.push(chunk));
        try {
          ctx.terminal.write(keys);
          const pattern = new RegExp(wait_for_pattern);
          const deadline = Date.now() + timeout_ms;
          while (true) {
            if (pattern.test(buf.join(''))) break;
            if (Date.now() > deadline) {
              throw new Error('terminal_send_keys: wait_for_pattern timed out');
            }
            await ctx.sleep(POLL_MS);
          }
          const screen = await ctx.screen.snapshot();
          return { ok: true, screen };
        } finally {
          off();
        }
      },
    },
  ];
}
```

- [ ] **Step 5: Update `surfaceTool`**

Modify `src/main/mcp/tools/surface.ts`:

```ts
import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

export function surfaceTool(ctx: ToolContext): ToolDefinition {
  return {
    name: 'switch_surface',
    description: 'Swap the viewport between terminal and browser.',
    inputSchema: z.object({ surface: z.enum(['terminal', 'browser']) }),
    handler: async ({ surface }) => {
      ctx.switchSurface(surface);
      ctx.sendToController(ctx.CHANNELS['SystemEvent']!, { text: `switch_surface(${surface})`, level: 'tool' });
      const screen = await ctx.screen.snapshot();
      return { ok: true, screen };
    },
  };
}
```

- [ ] **Step 6: Run test to verify it passes + full suite**

Run: `pnpm test -- screen-snapshot-attach`
Expected: PASS — three cases, eight tools.

Run: `pnpm test`
Expected: no regressions. (`http-tool-server.test.ts` may need to be re-checked if it asserts on the exact return shape; if it does, the assertions should be loosened to `toMatchObject` style.)

- [ ] **Step 7: Typecheck**

Run: `pnpm typecheck`
Expected: clean.

- [ ] **Step 8: Commit**

```bash
git add src/main/mcp/tools/browser.ts src/main/mcp/tools/terminal.ts src/main/mcp/tools/surface.ts tests/screen-snapshot-attach.test.ts
git commit -m "feat(tools): attach screen snapshot to every viewport-affecting tool return"
```

---

### Task 8: TTS queue depth 8 → 2

**Files:**
- Modify: `src/main/tts/service.ts`
- Create: `tests/tts-queue-depth.test.ts`

- [ ] **Step 1: Write failing test**

Create `tests/tts-queue-depth.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';
import { TtsService } from '../src/main/tts/service';

describe('TtsService queue depth', () => {
  it('caps queue + in-flight at 2 — third utterance drops the oldest pending', async () => {
    // Use an engine that NEVER resolves so utterances accumulate.
    const engine = {
      synthesize: (_t: string, signal: AbortSignal) =>
        new Promise<{ samples: Float32Array; sampleRate: number }>((_, reject) => {
          signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    };
    const sendToController = vi.fn();
    const sendToNarration = vi.fn();
    const svc = new TtsService({
      engine: engine as any,
      sendToNarration,
      sendToController,
    });

    svc.speak(1, 'a'); // becomes in-flight
    svc.speak(2, 'b'); // pending
    svc.speak(3, 'c'); // should drop id=2

    // The "dropped utterance" log message is emitted via sendToController.
    expect(sendToController).toHaveBeenCalledWith(
      'controller:system-event',
      expect.objectContaining({ text: expect.stringContaining('dropped utterance 2') }),
    );
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- tts-queue-depth`
Expected: FAIL — current cap is 8, so three utterances do not trigger a drop.

- [ ] **Step 3: Lower the constant**

Modify `src/main/tts/service.ts`:

```ts
const MAX_TRACKED_UTTERANCES = 2;
```

Update the surrounding JSDoc to reflect the new cap rationale (paste-replace the block):

```ts
/**
 * Maximum number of utterances tracked at once (in-flight + pending).
 * Lowered from 8 → 2 once expect_screen began firing captions at the
 * observation moment: deeper queues only aggravate audio lag, since the
 * agent no longer needs to pre-queue many narrations. When `speak()`
 * would push past this cap, the oldest pending item is dropped.
 */
```

- [ ] **Step 4: Run test to verify it passes**

Run: `pnpm test -- tts-queue-depth`
Expected: PASS.

- [ ] **Step 5: Full suite**

Run: `pnpm test`
Expected: existing TTS tests pass (none assert on the cap > 2). `tts-fallback.test.ts` runs cleanly.

- [ ] **Step 6: Commit**

```bash
git add src/main/tts/service.ts tests/tts-queue-depth.test.ts
git commit -m "fix(tts): lower MAX_TRACKED_UTTERANCES from 8 to 2 (expect-bound captions remove the need)"
```

---

### Task 9: Agent prompt — `expect_screen` catalog, bound-say rule, snapshot rule, renderer

**Files:**
- Modify: `src/main/agent/prompts.ts`
- Create: `tests/agent-prompt-expect.test.ts`

- [ ] **Step 1: Write failing test**

Create `tests/agent-prompt-expect.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { renderPreamble, renderResolvedRunbook } from '../src/main/agent/prompts';
import type { ParsedRunbook } from '../src/main/runbook/types';

const RUNBOOK: ParsedRunbook = {
  frontmatter: { id: 't', title: 'T', surface: 'browser' },
  resolvedVariables: {},
  steps: [
    {
      index: 0,
      title: 'One',
      blocks: [
        { kind: 'expect', stepIndex: 0, spec: { selector: '#go', timeout_ms: 5000 } },
        { kind: 'say', stepIndex: 0, text: 'Welcome.', boundToExpect: true },
        { kind: 'instruction', stepIndex: 0, text: 'Click go.' },
      ],
    },
    {
      index: 1,
      title: 'Two',
      blocks: [
        { kind: 'say', stepIndex: 1, text: 'Legacy.', boundToExpect: false },
        { kind: 'instruction', stepIndex: 1, text: 'Done.' },
      ],
    },
  ],
};

describe('renderPreamble — expect_screen wiring', () => {
  it('lists expect_screen in the tool catalog', () => {
    const p = renderPreamble(RUNBOOK);
    expect(p).toMatch(/expect_screen/);
    expect(p).toMatch(/selector\?/);
    expect(p).toMatch(/terminal_pattern\?/);
    expect(p).toMatch(/on_timeout\?/);
  });

  it('contains a rule that bound say blocks must use expect_screen', () => {
    const p = renderPreamble(RUNBOOK);
    expect(p).toMatch(/bound `say` blocks?.*expect_screen/i);
  });

  it('contains the snapshot-grounded narrate rule', () => {
    const p = renderPreamble(RUNBOOK);
    expect(p).toMatch(/screen.*snapshot/i);
    expect(p).toMatch(/most recent tool/i);
  });
});

describe('renderResolvedRunbook — expect blocks', () => {
  it('emits expect fenced blocks before bound say blocks', () => {
    const r = renderResolvedRunbook(RUNBOOK);
    expect(r).toMatch(/```expect[\s\S]*selector:\s*'#go'[\s\S]*```[\s\S]*```say[\s\S]*Welcome\.[\s\S]*```/);
  });

  it('omits expect for legacy steps', () => {
    const r = renderResolvedRunbook(RUNBOOK);
    const step2 = r.split('## Step 2 — Two')[1] ?? '';
    expect(step2).not.toMatch(/```expect/);
    expect(step2).toMatch(/```say[\s\S]*Legacy\./);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test -- agent-prompt-expect`
Expected: FAIL — prompt and renderer don't know about `expect`.

- [ ] **Step 3: Update `src/main/agent/prompts.ts`**

Replace the file with:

```ts
import type { ParsedRunbook } from '../runbook/types';

export function renderPreamble(runbook: ParsedRunbook): string {
  const totalSayBlocks = runbook.steps.reduce(
    (acc, s) => acc + s.blocks.filter(b => b.kind === 'say').length,
    0,
  );
  const resolvedRunbook = renderResolvedRunbook(runbook);
  return `# agent_humanoide preamble

You are the "performer" of a live screen-shared demo. The human presenter
will talk over the demo; you drive the surfaces and narrate.

## How to call tools

All actions in this demo are executed by invoking a single shell command
via the Bash tool:

    humanoide <tool_name> '<json_args>'

The wrapper sends a POST to the local controller and prints the JSON response.
Always pass arguments as a single-quoted JSON object.

### Examples

    humanoide narrate '{"text":"Welcome to the demo."}'
    humanoide step_marker '{"index":1,"total":4}'
    humanoide browser_goto '{"url":"https://news.ycombinator.com/"}'
    humanoide expect_screen '{"selector":"#go","say":"We have landed.","timeout_ms":6000}'
    humanoide switch_surface '{"surface":"terminal"}'
    humanoide terminal_run '{"command":"curl -s https://news.ycombinator.com | head -n 40"}'
    humanoide end_demo '{"summary":"Demo complete."}'

The Bash tool is allowed **only** for \`humanoide ...\` invocations.

## Available tools and their argument shapes

- \`narrate\`            \`{text:string}\`              — free-form caption (must be grounded in latest screen snapshot)
- \`narrate_verbatim\`   \`{text:string}\`              — verbatim caption for an UN-BOUND say block (no preceding expect)
- \`expect_screen\`      \`{selector?, text?, url_includes?, terminal_pattern?, timeout_ms?, say, on_timeout?}\`
                                                            — wait for an observable transition, then atomically fire the bound say
- \`switch_surface\`     \`{surface:"terminal"|"browser"}\`
- \`browser_goto\`       \`{url:string}\`
- \`browser_click\`      \`{selector?:string, text?:string}\`
- \`browser_type\`       \`{selector:string, text:string}\`
- \`browser_wait\`       \`{selector?:string, text?:string, timeout_ms?:number}\`
- \`browser_screenshot\` \`{}\`
- \`browser_eval\`       \`{js:string}\`
- \`terminal_run\`       \`{command:string, wait_for_pattern?:string}\`
- \`terminal_type\`      \`{text:string, with_enter?:boolean}\`
- \`terminal_send_keys\` \`{keys:string, wait_for_pattern?:string, timeout_ms?:number}\`
- \`chat_post\`          \`{text:string}\`
- \`step_marker\`        \`{index:number, total:number}\`
- \`end_demo\`           \`{summary:string}\`

Every viewport-affecting tool above returns a \`screen\` field describing the
current surface (URL, visible text, interactive elements, terminal tail).
Read it. Narrate from it.

## Hard rules

1. Execute every \`say\` block VERBATIM, in order, via EITHER \`narrate_verbatim\` (un-bound) OR \`expect_screen\` (bound). There are ${totalSayBlocks} say blocks in this runbook. Never paraphrase a \`say\` block.
2. **Bound \`say\` blocks fire ONLY via \`expect_screen\`.** When a step contains an \`expect\` block immediately followed by a \`say\` block, call \`expect_screen\` with the expect spec AND the say text in one call. Do NOT call \`narrate_verbatim\` for that say — \`expect_screen\` fires the caption + audio atomically when the screen lands. Un-bound \`say\` blocks (no preceding \`expect\`) still go via \`narrate_verbatim\`.
3. Default to human pacing. The Performer enforces character-by-character timing. **Never insert manual delays of any kind.** Do not call any "pause" or "wait" tool, do not insert sleeps. Bridge waits with narration, not silence.
4. Between actions, watch the chat. If the user says "pause" or "stop", halt and acknowledge via \`chat_post\`.
5. **On any failure, error, retry, or recovery — the audience hears about it first.** Selector not found, command timeout, HTTP error, unexpected DOM, anything: call \`narrate\` IMMEDIATELY with a plain-English audience-facing version of what just went wrong and what you're about to try.
6. Emit \`step_marker\` at the START of every step.
7. When the runbook is complete, call \`end_demo\` with a one-sentence summary.
8. Begin executing as soon as you receive a "begin" or "start" message from the user. Do not ask for confirmation.
9. **Free-form \`narrate\` calls MUST be grounded in the latest \`screen\` snapshot.** Every viewport-affecting tool return now includes a \`screen\` object describing what is actually on the surface. Every \`narrate\` call you make must describe what is in that snapshot — not what you planned to do, not what you expect next. If your most recent tool result has no \`screen\` field (e.g. the most recent call was \`narrate\` itself or \`chat_post\`), issue a no-op \`browser_eval '{"js":"1"}'\` (or any viewport tool) BEFORE narrating to refresh the snapshot. Forbidden: narrating an action you have not yet performed; narrating a state the snapshot does not support; narrating "waiting for X" when the snapshot already shows X is present.
10. **Verify each step's precondition against reality BEFORE executing its scripted actions.** Sessions persist across runs. If a step's bound \`expect\` would describe a state we are already past, use \`on_timeout: skip_say\` on that \`expect_screen\` call and \`narrate\` the actual state instead.

## Runbook (execute the steps below, top to bottom)

${resolvedRunbook}
`;
}

export function renderResolvedRunbook(runbook: ParsedRunbook): string {
  const lines: string[] = [];
  lines.push(`---`);
  lines.push(`id: ${runbook.frontmatter.id}`);
  lines.push(`title: ${runbook.frontmatter.title}`);
  lines.push(`surface: ${runbook.frontmatter.surface}`);
  if (runbook.frontmatter.start_url) lines.push(`start_url: ${runbook.frontmatter.start_url}`);
  if (runbook.frontmatter.start_command) lines.push(`start_command: ${runbook.frontmatter.start_command}`);
  lines.push(`---`);
  lines.push('');
  for (const step of runbook.steps) {
    lines.push(`## Step ${step.index + 1} — ${step.title}`);
    lines.push('');
    for (const block of step.blocks) {
      if (block.kind === 'instruction') {
        lines.push(block.text);
        lines.push('');
      } else if (block.kind === 'expect') {
        lines.push('```expect');
        for (const [k, v] of Object.entries(block.spec)) {
          if (v === undefined) continue;
          if (typeof v === 'string') lines.push(`${k}: '${v.replace(/'/g, "''")}'`);
          else lines.push(`${k}: ${v}`);
        }
        lines.push('```');
        lines.push('');
      } else {
        lines.push('```say');
        lines.push(block.text);
        lines.push('```');
        lines.push('');
      }
    }
  }
  return lines.join('\n');
}
```

- [ ] **Step 4: Run test to verify it passes + full suite**

Run: `pnpm test -- agent-prompt-expect`
Expected: all five PASS.

Run: `pnpm test`
Expected: no regressions in `agent-cli.test.ts` / `agent-session.test.ts` (they may match patterns on rule text that has been renumbered — adjust those tests' regexes if they break, since rule numbering changed).

- [ ] **Step 5: Typecheck**

Run: `pnpm typecheck`
Expected: clean.

- [ ] **Step 6: Commit**

```bash
git add src/main/agent/prompts.ts tests/agent-prompt-expect.test.ts
git commit -m "feat(agent): preamble teaches expect_screen, bound-say discipline, snapshot-grounded narrate"
```

---

### Task 10: Wire `ScreenService` + `expect_screen` into main + registry

**Files:**
- Modify: `src/main/index.ts`

This task has no new unit tests; the wiring is exercised by the existing autostart integration loop in Task 11.

- [ ] **Step 1: Import `ScreenService` and `expectScreenTool`**

At the top of `src/main/index.ts`, with the other imports:

```ts
import { ScreenService } from './surfaces/screen';
import { expectScreenTool } from './mcp/tools/expect-screen';
```

- [ ] **Step 2: Instantiate `ScreenService` after `BrowserController` and `TerminalController` are created**

Find the existing instantiation block for `browser` and `terminal` controllers and `stateMachine`. After them, add:

```ts
const screen = new ScreenService({
  captureBrowserSnapshot: () => browser.captureBrowserSnapshot(),
  captureTerminalSnapshot: () => terminal.captureTerminalSnapshot(),
  getCurrentSurface: () => stateMachine.surface,
});
```

(If `stateMachine` does not expose `surface` as a public getter, add one in `src/main/performer/state.ts` returning the current surface. Inspect `state.ts` and add the getter if needed.)

- [ ] **Step 3: Pass `screen` into `ToolContext`**

Find the `buildToolContext()` / `ctx` object construction in `src/main/index.ts` and add `screen` to it:

```ts
const ctx: ToolContext = {
  performer,
  stateMachine,
  browser,
  terminal,
  screen,
  sendToController,
  sendToViewport,
  sendToNarration,
  switchSurface,
  CHANNELS: CHANNELS as unknown as Record<string, string>,
  sleep,
  tts,
  nextUtteranceId,
};
```

- [ ] **Step 4: Register `expect_screen` in the registry**

Find the existing registry registrations (the `narrateTools`, `browserTools`, `terminalTools`, `surfaceTool`, etc.) and register the new tool alongside:

```ts
registry.register(expectScreenTool(ctx));
```

- [ ] **Step 5: Verify `stateMachine.surface` exists; add if missing**

Read `src/main/performer/state.ts`. If `DemoStateMachine` does not have a public read of the current surface, add:

```ts
get surface(): Surface {
  return this.currentSurface;
}
```

(Type imports as needed. If the state machine uses a different field name internally, return that. Keep the change minimal.)

- [ ] **Step 6: Typecheck**

Run: `pnpm typecheck`
Expected: clean. If the state-machine getter caused a downstream type change, fix at the call site.

- [ ] **Step 7: Full test suite**

Run: `pnpm test`
Expected: all green.

- [ ] **Step 8: Commit**

```bash
git add src/main/index.ts src/main/performer/state.ts
git commit -m "feat(wiring): construct ScreenService, register expect_screen, expose stateMachine.surface"
```

---

### Task 11: Apply milestones to the JFrog runbook per spec §11.2

**Files:**
- Modify: `runbooks/example-jfrog-wingman-onboard.md`

No unit tests; this is content + an integration smoke.

- [ ] **Step 1: Add the six expect blocks per spec §11.2**

Edit `runbooks/example-jfrog-wingman-onboard.md` to insert the following blocks. Match the spec table exactly. Where a say block is split, move the "upcoming action" half into a free-form `narrate` line in the prose (the runbook instructs the agent via prose; the actual `narrate` happens at runtime).

For Step 2 (pre): insert at the top of the step body, before the existing prose:

````
```expect
selector: 'input[name="username"]'
timeout_ms: 4000
on_timeout: skip_say
```

```say
I'm typing the admin username and password the same way a real operator would. Nothing fancy — just the bootstrap credentials this fresh instance was provisioned with. In a real environment you'd be using SSO or a vault-managed secret here.
```
````

(Then delete the existing un-bound say block in Step 2 — it has been moved into the bound position above.)

For Step 4 — insert before the existing say block:

````
```expect
selector: 'button[data-cy="generateAdminTokenBtn"]'
timeout_ms: 10000
```
````

For Step 5 — insert before the existing say block:

````
```expect
selector: 'p[data-cy="scopedToken"]'
timeout_ms: 10000
```
````

For Step 9 — replace the existing say block with a free-form narrate directive at the start of the step (audience hears the upcoming intent), then add at the moment of polling readiness:

````
```expect
terminal_pattern: 'INSPECTOR_READY'
timeout_ms: 90000
```

```say
The MCP Inspector is now reachable on port 6274 — Anthropic's official MCP debugger, one npx away, no install. From here the audience can watch any MCP client speak the protocol against a real server.
```
````

And add a prose instruction near the top of Step 9 telling the agent: "Before the launch commands run, `narrate` a one-sentence intro grounded in the snapshot (e.g. 'we're now in the terminal, about to start the Inspector in the background — npx may take 30 to 60 seconds on a cold cache')."

For Step 12 — insert before the existing say block:

````
```expect
text: 'Tools'
timeout_ms: 30000
```
````

For Step 13 — insert before the existing say block:

````
```expect
selector: '[data-testid*="tool"]'
timeout_ms: 10000
```
````

- [ ] **Step 2: Parse-validate the runbook**

Run: `pnpm test -- runbook-parser-expect`
Expected: PASS. Then run the existing `runbook-parser.test.ts` indirectly via `pnpm test` to confirm no regression.

- [ ] **Step 3: Sanity-load the runbook in a one-shot script**

Use the existing loader to confirm the JFrog runbook parses without error:

```bash
node --experimental-strip-types --no-warnings -e "
import('./src/main/runbook/loader.ts').then(async ({ loadRunbookById }) => {
  const rb = await loadRunbookById('example-jfrog-wingman-onboard');
  const expects = rb.steps.flatMap(s => s.blocks.filter(b => b.kind === 'expect'));
  const boundSays = rb.steps.flatMap(s => s.blocks.filter(b => b.kind === 'say' && b.boundToExpect));
  console.log(JSON.stringify({ expects: expects.length, boundSays: boundSays.length }));
}).catch(e => { console.error(e); process.exit(1); });
"
```

Expected: `{"expects":6,"boundSays":6}` (or 6/6 — every expect should be followed by a bound say after the edits).

If the loader can't be invoked via `node --experimental-strip-types` directly (Node version too old), skip this step — the `pnpm test` run above already exercises the parser.

- [ ] **Step 4: Commit**

```bash
git add runbooks/example-jfrog-wingman-onboard.md
git commit -m "feat(runbook): add expect milestones to JFrog Wingman runbook per spec §11.2"
```

---

### Task 12: Integration smoke + acceptance check

**Files:** none (verification only)

- [ ] **Step 1: Run the autostart loop end-to-end**

```bash
rm -f /tmp/humanoide-dev.log
HUMANOIDE_AUTOSTART=1 pnpm dev > /tmp/humanoide-dev.log 2>&1 &
APP_PID=$!
until grep -qE 'end_demo|CLI exited|timed out' /tmp/humanoide-dev.log; do sleep 5; done
kill $APP_PID 2>/dev/null || true
```

- [ ] **Step 2: Verify `expect_screen` fired for every milestone**

```bash
grep -E '\[http\] (-> |<- )(expect_screen|narrate)' /tmp/humanoide-dev.log
```

Expected: at least 6 `-> tool expect_screen` lines (one per milestone). Each should be paired with a `<- tool expect_screen ok` within seconds.

- [ ] **Step 3: Verify no `narrate_verbatim` was called for a bound say block**

```bash
grep -E '\[http\] -> tool narrate_verbatim' /tmp/humanoide-dev.log | wc -l
```

Expected: 0 for the steps with expect blocks (Steps 2/4/5/9/12/13). Any other un-bound say blocks the agent encounters MAY still use `narrate_verbatim`.

- [ ] **Step 4: Verify no test regressions**

```bash
pnpm test
pnpm typecheck
```

Expected: all green.

- [ ] **Step 5: Manual smoke (subjective)**

Run `pnpm dev` (without autostart), pick the JFrog runbook in the Controller, and start it. Watch the Narration window throughout:

1. For each of the six milestones, the verbatim caption appears at the same visible instant the screen lands — not earlier, not later.
2. During typing / page-loading actions, free-form `narrate` lines describe the current state (no captions that contradict the visible screen).
3. Force a recovery: kill the JFrog backend mid-demo or break the inspector URL. Confirm the agent narrates the failure in plain English before retrying.

- [ ] **Step 6: Commit (if any final tweaks needed)**

If steps 1-5 surfaced any tweaks (rule wording, timeout values, snapshot field), commit them now with a focused message. Otherwise no commit.

- [ ] **Step 7: Push the branch**

```bash
git push -u origin feature/narration-viewport-sync
```

(Skip if the user explicitly asked you NOT to push.)

---

## Self-Review

**Spec coverage** — every section traces to a task:

- §1–2 Problem + Goal → covered as motivation; no implementation task needed.
- §3 Design decisions (auto-attach, step-level milestones, inline expect, free-narrate-cites-snapshot, atomic caption+TTS, backward-compat) → Tasks 5–9 implement; Task 11 exercises.
- §4 Architecture overview → Tasks 5, 6, 10 wire it.
- §5 Runbook DSL → Tasks 1–2.
- §6 expect_screen tool → Task 6.
- §7 ScreenService + sources → Tasks 3, 4, 5.
- §8 Agent prompt updates → Task 9.
- §9 TTS queue depth → Task 8.
- §10 Testing → Tasks 2, 4, 5, 6, 7, 8, 9 each include their own tests; Task 12 covers integration + manual smoke.
- §11 Rollout (JFrog milestones) → Task 11.
- §12 Files touched → cross-checked against the File Structure table.
- §13 Out of scope → not implemented (correctly).
- §14 Acceptance criteria → all five validated in Task 12.

**Placeholder scan** — none found. Every step shows the exact code or command.

**Type consistency** — `ExpectSpec` shape, `ScreenSnapshot` shape, `RunbookBlock` union, and the `expect_screen` return shape are consistent between Tasks 1, 2, 5, 6, 7. The `boundToExpect: boolean` field on `say` is set everywhere it's read.

**Risk note worth flagging during execution:** Task 10 assumes `DemoStateMachine` exposes the current surface. If it doesn't, the implementer must add a minimal getter — Task 10 Step 5 covers this. If the actual field name differs, the implementer should adjust the getter body and keep the call site (`stateMachine.surface`) unchanged.

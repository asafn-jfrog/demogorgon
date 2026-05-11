# agent_humanoide POC Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build an Electron-based two-window Mac app that runs LLM-driven live demos: presenter picks a Markdown runbook, an external CLI (Claude Code or Cursor CLI) is spawned with an embedded MCP server exposing demo-control tools, and the agent performs the demo in an embedded terminal or browser surface with human-like pacing and on-screen narration.

**Architecture:** Electron + TypeScript shell. Main process hosts: an MCP server exposing demo tools, a Performer that enforces pacing + cancellation, Terminal + Browser surface controllers, and a child-process wrapper for the LLM CLI in stream-json mode. Two `BrowserWindow`s render: a presenter-facing **Controller** (chat + transport + event log) and an audience-facing **Viewport** (full-bleed terminal/browser + narration caption). IPC carries a `target` discriminator.

**Tech Stack:** Electron 32, TypeScript 5, electron-vite 2, React 18, node-pty 1, xterm 5, @modelcontextprotocol/sdk 1, gray-matter 4, zod 3, vitest 2.

**Reference spec:** `docs/superpowers/specs/2026-05-11-agent-humanoide-design.md`

---

## Phase A — Bootstrap (Tasks 1-2)

### Task 1: Project scaffold — package.json, tsconfig, vite config, vitest

**Files:**
- Create: `package.json`
- Create: `tsconfig.json`
- Create: `tsconfig.node.json`
- Create: `electron.vite.config.ts`
- Create: `vitest.config.ts`
- Create: `.env.example`
- Modify: `.gitignore` (already exists; extend)

- [ ] **Step 1: Write `package.json`**

```json
{
  "name": "agent-humanoide",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "out/main/index.js",
  "scripts": {
    "dev": "electron-vite dev",
    "build": "electron-vite build",
    "start": "electron-vite preview",
    "typecheck": "tsc --noEmit -p tsconfig.json && tsc --noEmit -p tsconfig.node.json",
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "dependencies": {
    "@modelcontextprotocol/sdk": "^1.0.0",
    "gray-matter": "^4.0.3",
    "node-pty": "^1.0.0",
    "react": "^18.3.0",
    "react-dom": "^18.3.0",
    "@xterm/xterm": "^5.5.0",
    "@xterm/addon-fit": "^0.10.0",
    "zod": "^3.23.0"
  },
  "devDependencies": {
    "@types/node": "^20.12.0",
    "@types/react": "^18.3.0",
    "@types/react-dom": "^18.3.0",
    "@vitejs/plugin-react": "^4.3.0",
    "electron": "^32.0.0",
    "electron-vite": "^2.3.0",
    "typescript": "^5.5.0",
    "vite": "^5.4.0",
    "vitest": "^2.1.0"
  }
}
```

- [ ] **Step 2: Write `tsconfig.json` (renderer/shared)**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "isolatedModules": true,
    "resolveJsonModule": true,
    "baseUrl": ".",
    "paths": {
      "@shared/*": ["src/shared/*"]
    }
  },
  "include": ["src/renderer", "src/shared", "src/preload"]
}
```

- [ ] **Step 3: Write `tsconfig.node.json` (main process + tests)**

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022"],
    "module": "ESNext",
    "moduleResolution": "bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "isolatedModules": true,
    "resolveJsonModule": true,
    "types": ["node"],
    "baseUrl": ".",
    "paths": {
      "@shared/*": ["src/shared/*"]
    }
  },
  "include": ["src/main", "src/shared", "tests", "vitest.config.ts", "electron.vite.config.ts"]
}
```

- [ ] **Step 4: Write `electron.vite.config.ts`**

```ts
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      lib: { entry: resolve('src/main/index.ts') },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          controller: resolve('src/preload/controller.ts'),
          viewport: resolve('src/preload/viewport.ts'),
        },
      },
    },
  },
  renderer: {
    root: '.',
    resolve: { alias: { '@shared': resolve('src/shared') } },
    build: {
      rollupOptions: {
        input: {
          controller: resolve('src/renderer/controller/index.html'),
          viewport: resolve('src/renderer/viewport/index.html'),
        },
      },
    },
    plugins: [react()],
  },
});
```

- [ ] **Step 5: Write `vitest.config.ts`**

```ts
import { defineConfig } from 'vitest/config';
import { resolve } from 'node:path';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
  resolve: { alias: { '@shared': resolve('src/shared') } },
});
```

- [ ] **Step 6: Write `.env.example`**

```
# Which LLM CLI to spawn: 'claude' (default) or 'cursor'
LLM_PROVIDER=claude

# Path to the runbooks directory (absolute or relative to project root)
RUNBOOKS_DIR=./runbooks
```

- [ ] **Step 7: Extend `.gitignore`**

Add (append to existing):
```
out/
.vite/
*.tsbuildinfo
```

- [ ] **Step 8: Install dependencies**

Run: `pnpm install`
Expected: dependencies install; node-pty triggers native rebuild (may print warnings, that's OK on macOS).

- [ ] **Step 9: Verify typecheck baseline**

Run: `pnpm typecheck`
Expected: passes (no source files yet — tsc accepts empty include).

- [ ] **Step 10: Commit**

```bash
git add package.json tsconfig.json tsconfig.node.json electron.vite.config.ts vitest.config.ts .env.example .gitignore pnpm-lock.yaml
git commit -m "chore: scaffold electron-vite + typescript + vitest"
```

---

### Task 2: Shared types and IPC contracts

**Files:**
- Create: `src/shared/types.ts`
- Create: `src/shared/ipc-contracts.ts`
- Create: `tests/ipc-contracts.test.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/ipc-contracts.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { ChatSendSchema, NarrateEventSchema, StateUpdateSchema } from '@shared/ipc-contracts';

describe('ipc-contracts', () => {
  it('accepts a valid chat:send payload', () => {
    const ok = ChatSendSchema.safeParse({ text: 'hello' });
    expect(ok.success).toBe(true);
  });

  it('rejects an empty chat:send payload', () => {
    const bad = ChatSendSchema.safeParse({ text: '' });
    expect(bad.success).toBe(false);
  });

  it('accepts a narration event with verbatim flag', () => {
    const ok = NarrateEventSchema.safeParse({ text: 'hi', verbatim: true });
    expect(ok.success).toBe(true);
  });

  it('accepts a state update with all known states', () => {
    for (const status of ['idle', 'starting', 'running', 'paused', 'stopped', 'done', 'errored'] as const) {
      const ok = StateUpdateSchema.safeParse({ status });
      expect(ok.success).toBe(true);
    }
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm test`
Expected: FAIL — module `@shared/ipc-contracts` not found.

- [ ] **Step 3: Write `src/shared/types.ts`**

```ts
export type Surface = 'terminal' | 'browser';

export type DemoStatus =
  | 'idle'
  | 'starting'
  | 'running'
  | 'paused'
  | 'stopped'
  | 'done'
  | 'errored';

export interface RunbookFrontmatter {
  id: string;
  title: string;
  surface: Surface;
  start_url?: string;
  start_command?: string;
  variables?: Record<string, string>;
  duration?: string;
  pacing?: 'human' | 'fast';
}

export type RunbookBlock =
  | { kind: 'instruction'; stepIndex: number; text: string }
  | { kind: 'say'; stepIndex: number; text: string };

export interface ParsedRunbook {
  frontmatter: RunbookFrontmatter;
  steps: Array<{ index: number; title: string; blocks: RunbookBlock[] }>;
  resolvedVariables: Record<string, string>;
}

export type IpcTarget = 'controller' | 'viewport';
```

- [ ] **Step 4: Write `src/shared/ipc-contracts.ts`**

```ts
import { z } from 'zod';

export const ChatSendSchema = z.object({
  text: z.string().min(1),
});
export type ChatSend = z.infer<typeof ChatSendSchema>;

export const ChatAgentTextSchema = z.object({
  text: z.string(),
});

export const SystemEventSchema = z.object({
  text: z.string(),
  level: z.enum(['tool', 'state', 'error']).default('tool'),
});

export const StateUpdateSchema = z.object({
  status: z.enum(['idle', 'starting', 'running', 'paused', 'stopped', 'done', 'errored']),
  currentStep: z.number().optional(),
  totalSteps: z.number().optional(),
  runbookId: z.string().optional(),
});

export const NarrateEventSchema = z.object({
  text: z.string(),
  verbatim: z.boolean().default(false),
});

export const SurfaceSwitchSchema = z.object({
  surface: z.enum(['terminal', 'browser']),
});

export const TerminalDataSchema = z.object({
  chunk: z.string(),
});

export const RunbookListItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  surface: z.enum(['terminal', 'browser']),
  duration: z.string().optional(),
  path: z.string(),
});

export const StartDemoSchema = z.object({
  runbookId: z.string(),
  overrides: z.record(z.string()).optional(),
});

export const CHANNELS = {
  // Controller → main
  ChatSend: 'controller:chat:send',
  TransportStart: 'controller:transport:start',
  TransportPause: 'controller:transport:pause',
  TransportResume: 'controller:transport:resume',
  TransportStop: 'controller:transport:stop',
  ListRunbooks: 'controller:runbooks:list',
  // Main → controller
  ChatAgentText: 'controller:chat:agent-text',
  SystemEvent: 'controller:system-event',
  StateUpdate: 'controller:state-update',
  // Main → viewport
  Narrate: 'viewport:narrate',
  SurfaceSwitch: 'viewport:surface:switch',
  TerminalData: 'viewport:terminal:data',
  CursorMove: 'viewport:cursor:move',
  // Viewport → main
  TerminalInput: 'viewport:terminal:input',
} as const;
```

- [ ] **Step 5: Run the test again**

Run: `pnpm test`
Expected: 4 tests pass.

- [ ] **Step 6: Commit**

```bash
git add src/shared/ tests/ipc-contracts.test.ts
git commit -m "feat(shared): types and zod-validated IPC contracts"
```

---

## Phase B — Core Logic (Tasks 3-5)

### Task 3: Runbook parser (frontmatter + step/say blocks + variable substitution)

**Files:**
- Create: `src/main/runbook/types.ts`
- Create: `src/main/runbook/parser.ts`
- Create: `tests/runbook-parser.test.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/runbook-parser.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { parseRunbook } from '../src/main/runbook/parser';

const SAMPLE = `---
id: auth-flow
title: Signup
surface: browser
start_url: https://example.com
variables:
  email: "user@example.com"
  org: "Acme"
---

## Step 1 — Land
Open the homepage.

\`\`\`say
Welcome to {{org}}.
\`\`\`

## Step 2 — Submit
Type {{email}}.

\`\`\`say
Watch this.
\`\`\`

Submit the form.

\`\`\`say
Done.
\`\`\`
`;

describe('parseRunbook', () => {
  it('parses frontmatter', () => {
    const r = parseRunbook(SAMPLE);
    expect(r.frontmatter.id).toBe('auth-flow');
    expect(r.frontmatter.surface).toBe('browser');
    expect(r.frontmatter.start_url).toBe('https://example.com');
  });

  it('splits into two steps', () => {
    const r = parseRunbook(SAMPLE);
    expect(r.steps).toHaveLength(2);
    expect(r.steps[0].title).toBe('Land');
    expect(r.steps[1].title).toBe('Submit');
  });

  it('separates instruction and say blocks in order', () => {
    const r = parseRunbook(SAMPLE);
    const s1 = r.steps[0].blocks;
    expect(s1[0]).toMatchObject({ kind: 'instruction' });
    expect(s1[1]).toMatchObject({ kind: 'say' });
    const s2 = r.steps[1].blocks;
    expect(s2.map(b => b.kind)).toEqual(['instruction', 'say', 'instruction', 'say']);
  });

  it('substitutes variables in say blocks', () => {
    const r = parseRunbook(SAMPLE);
    const sayBlocks = r.steps.flatMap(s => s.blocks).filter(b => b.kind === 'say');
    expect(sayBlocks[0].text).toContain('Acme');
    expect(sayBlocks[0].text).not.toContain('{{org}}');
  });

  it('substitutes variables in instruction blocks', () => {
    const r = parseRunbook(SAMPLE);
    const step2first = r.steps[1].blocks[0];
    expect(step2first.text).toContain('user@example.com');
  });

  it('applies overrides on top of frontmatter variables', () => {
    const r = parseRunbook(SAMPLE, { email: 'override@x.com' });
    expect(r.resolvedVariables.email).toBe('override@x.com');
    const step2first = r.steps[1].blocks[0];
    expect(step2first.text).toContain('override@x.com');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test tests/runbook-parser.test.ts`
Expected: FAIL — cannot find `parser`.

- [ ] **Step 3: Write `src/main/runbook/types.ts`**

```ts
export type {
  RunbookBlock,
  RunbookFrontmatter,
  ParsedRunbook,
  Surface,
} from '../../shared/types';
```

- [ ] **Step 4: Write `src/main/runbook/parser.ts`**

```ts
import matter from 'gray-matter';
import type { ParsedRunbook, RunbookBlock, RunbookFrontmatter } from './types';

const STEP_HEADING = /^##\s+Step\s+\d+\s*[—-]\s*(.+?)\s*$/m;
const SAY_FENCE = /```say\s*\n([\s\S]*?)\n```/g;

export function parseRunbook(
  source: string,
  overrides: Record<string, string> = {},
): ParsedRunbook {
  const { data, content } = matter(source);
  const frontmatter = data as RunbookFrontmatter;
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
      current = { title: m[1], body: [] };
    } else if (current) {
      current.body.push(line);
    }
  }
  if (current) out.push({ title: current.title, body: current.body.join('\n') });
  return out;
}

function parseBlocks(
  body: string,
  stepIndex: number,
  vars: Record<string, string>,
): RunbookBlock[] {
  const blocks: RunbookBlock[] = [];
  let lastIndex = 0;
  for (const match of body.matchAll(/```say\s*\n([\s\S]*?)\n```/g)) {
    const before = body.slice(lastIndex, match.index).trim();
    if (before) {
      blocks.push({ kind: 'instruction', stepIndex, text: substitute(before, vars) });
    }
    blocks.push({ kind: 'say', stepIndex, text: substitute(match[1].trim(), vars) });
    lastIndex = (match.index ?? 0) + match[0].length;
  }
  const tail = body.slice(lastIndex).trim();
  if (tail) blocks.push({ kind: 'instruction', stepIndex, text: substitute(tail, vars) });
  return blocks;
}

function substitute(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{(\w+)\}\}/g, (_, key) => vars[key] ?? `{{${key}}}`);
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `pnpm test tests/runbook-parser.test.ts`
Expected: 6 tests pass.

- [ ] **Step 6: Commit**

```bash
git add src/main/runbook/ tests/runbook-parser.test.ts
git commit -m "feat(runbook): parser with frontmatter, step/say blocks, variable substitution"
```

---

### Task 4: Performer state machine

**Files:**
- Create: `src/main/performer/state.ts`
- Create: `tests/state-machine.test.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/state-machine.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';
import { DemoStateMachine } from '../src/main/performer/state';

describe('DemoStateMachine', () => {
  it('starts in idle', () => {
    const m = new DemoStateMachine();
    expect(m.status).toBe('idle');
  });

  it('idle → starting → running on start+ready', () => {
    const m = new DemoStateMachine();
    m.dispatch({ type: 'start' });
    expect(m.status).toBe('starting');
    m.dispatch({ type: 'ready' });
    expect(m.status).toBe('running');
  });

  it('pause / resume from running', () => {
    const m = new DemoStateMachine();
    m.dispatch({ type: 'start' });
    m.dispatch({ type: 'ready' });
    m.dispatch({ type: 'pause' });
    expect(m.status).toBe('paused');
    m.dispatch({ type: 'resume' });
    expect(m.status).toBe('running');
  });

  it('stop from running → stopped', () => {
    const m = new DemoStateMachine();
    m.dispatch({ type: 'start' });
    m.dispatch({ type: 'ready' });
    m.dispatch({ type: 'stop' });
    expect(m.status).toBe('stopped');
  });

  it('rejects invalid transitions silently and logs', () => {
    const m = new DemoStateMachine();
    expect(() => m.dispatch({ type: 'pause' })).not.toThrow();
    expect(m.status).toBe('idle');
  });

  it('notifies observers on each transition', () => {
    const m = new DemoStateMachine();
    const fn = vi.fn();
    m.subscribe(fn);
    m.dispatch({ type: 'start' });
    expect(fn).toHaveBeenCalledWith(expect.objectContaining({ status: 'starting' }));
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test tests/state-machine.test.ts`
Expected: FAIL — cannot find `state`.

- [ ] **Step 3: Write `src/main/performer/state.ts`**

```ts
import type { DemoStatus } from '../../shared/types';

export type StateEvent =
  | { type: 'start' }
  | { type: 'ready' }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'stop' }
  | { type: 'end' }
  | { type: 'error'; message: string }
  | { type: 'step'; index: number; total: number };

export interface StateSnapshot {
  status: DemoStatus;
  currentStep?: number;
  totalSteps?: number;
  errorMessage?: string;
}

const TRANSITIONS: Record<DemoStatus, Partial<Record<StateEvent['type'], DemoStatus>>> = {
  idle:     { start: 'starting' },
  starting: { ready: 'running', error: 'errored', stop: 'stopped' },
  running:  { pause: 'paused', stop: 'stopped', end: 'done', error: 'errored', step: 'running' },
  paused:   { resume: 'running', stop: 'stopped', error: 'errored' },
  stopped:  { start: 'starting' },
  done:     { start: 'starting' },
  errored:  { start: 'starting' },
};

type Observer = (snapshot: StateSnapshot) => void;

export class DemoStateMachine {
  private snapshot: StateSnapshot = { status: 'idle' };
  private observers = new Set<Observer>();

  get status(): DemoStatus {
    return this.snapshot.status;
  }

  getSnapshot(): StateSnapshot {
    return { ...this.snapshot };
  }

  dispatch(event: StateEvent): void {
    const next = TRANSITIONS[this.snapshot.status][event.type];
    if (!next) {
      // invalid transition — silently ignore (but log for visibility)
      console.warn(`[state] ignored ${event.type} in ${this.snapshot.status}`);
      return;
    }
    const updates: Partial<StateSnapshot> = { status: next };
    if (event.type === 'step') {
      updates.currentStep = event.index;
      updates.totalSteps = event.total;
    }
    if (event.type === 'error') {
      updates.errorMessage = event.message;
    }
    this.snapshot = { ...this.snapshot, ...updates };
    for (const obs of this.observers) obs(this.getSnapshot());
  }

  subscribe(fn: Observer): () => void {
    this.observers.add(fn);
    return () => this.observers.delete(fn);
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test tests/state-machine.test.ts`
Expected: 6 tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/main/performer/state.ts tests/state-machine.test.ts
git commit -m "feat(performer): state machine with idle/starting/running/paused/stopped/done/errored"
```

---

### Task 5: AbortController helpers + pacing utilities

**Files:**
- Create: `src/main/performer/abort.ts`
- Create: `src/main/performer/pacing.ts`
- Create: `tests/pacing.test.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/pacing.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';
import { typeWithPacing, sleep } from '../src/main/performer/pacing';

describe('typeWithPacing', () => {
  it('emits each character via callback', async () => {
    const chars: string[] = [];
    await typeWithPacing('abc', { delayMs: 0, onChar: c => chars.push(c) });
    expect(chars).toEqual(['a', 'b', 'c']);
  });

  it('respects AbortSignal mid-stream', async () => {
    const ctrl = new AbortController();
    const chars: string[] = [];
    const promise = typeWithPacing('abcdef', {
      delayMs: 5,
      signal: ctrl.signal,
      onChar: c => {
        chars.push(c);
        if (chars.length === 2) ctrl.abort();
      },
    });
    const result = await promise;
    expect(chars.length).toBeLessThan(6);
    expect(result.aborted).toBe(true);
    expect(result.typedCount).toBe(chars.length);
  });

  it('delays between characters when delayMs > 0', async () => {
    const start = Date.now();
    await typeWithPacing('abcd', { delayMs: 20, onChar: () => {} });
    const elapsed = Date.now() - start;
    // 4 chars × ~20ms = ~80ms (allow ±50ms timer slack)
    expect(elapsed).toBeGreaterThanOrEqual(60);
  });
});

describe('sleep', () => {
  it('resolves after the given ms', async () => {
    const start = Date.now();
    await sleep(30);
    expect(Date.now() - start).toBeGreaterThanOrEqual(20);
  });

  it('rejects when aborted', async () => {
    const ctrl = new AbortController();
    setTimeout(() => ctrl.abort(), 5);
    await expect(sleep(500, ctrl.signal)).rejects.toThrow(/aborted/i);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test tests/pacing.test.ts`
Expected: FAIL — modules not found.

- [ ] **Step 3: Write `src/main/performer/abort.ts`**

```ts
export class AbortedError extends Error {
  constructor() {
    super('Aborted');
    this.name = 'AbortedError';
  }
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new AbortedError();
}
```

- [ ] **Step 4: Write `src/main/performer/pacing.ts`**

```ts
import { AbortedError } from './abort';

export interface TypePacingOptions {
  delayMs: number;
  signal?: AbortSignal;
  onChar: (char: string, index: number) => void | Promise<void>;
}

export interface TypePacingResult {
  typedCount: number;
  aborted: boolean;
}

export async function typeWithPacing(
  text: string,
  opts: TypePacingOptions,
): Promise<TypePacingResult> {
  for (let i = 0; i < text.length; i++) {
    if (opts.signal?.aborted) return { typedCount: i, aborted: true };
    await opts.onChar(text[i]!, i);
    if (i < text.length - 1 && opts.delayMs > 0) {
      try {
        await sleep(opts.delayMs, opts.signal);
      } catch (err) {
        if (err instanceof AbortedError) return { typedCount: i + 1, aborted: true };
        throw err;
      }
    }
  }
  return { typedCount: text.length, aborted: false };
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new AbortedError());
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new AbortedError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface TweenOptions {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  durationMs: number;
  signal?: AbortSignal;
  onFrame: (x: number, y: number) => void | Promise<void>;
}

export async function tweenCursor(opts: TweenOptions): Promise<{ aborted: boolean }> {
  const fps = 60;
  const frames = Math.max(1, Math.round((opts.durationMs / 1000) * fps));
  const frameMs = opts.durationMs / frames;
  for (let i = 0; i <= frames; i++) {
    if (opts.signal?.aborted) return { aborted: true };
    const t = i / frames;
    const eased = easeInOutCubic(t);
    const x = opts.fromX + (opts.toX - opts.fromX) * eased;
    const y = opts.fromY + (opts.toY - opts.fromY) * eased;
    await opts.onFrame(x, y);
    if (i < frames) {
      try {
        await sleep(frameMs, opts.signal);
      } catch {
        return { aborted: true };
      }
    }
  }
  return { aborted: false };
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}
```

- [ ] **Step 5: Run tests to verify they pass**

Run: `pnpm test tests/pacing.test.ts`
Expected: 5 tests pass.

- [ ] **Step 6: Commit**

```bash
git add src/main/performer/abort.ts src/main/performer/pacing.ts tests/pacing.test.ts
git commit -m "feat(performer): pacing utilities (typeWithPacing, sleep, tweenCursor) with abort support"
```

---

## Phase C — Electron Shell + Two Windows (Tasks 6-7)

### Task 6: Electron main entry + Controller window

**Files:**
- Create: `src/main/index.ts`
- Create: `src/preload/controller.ts`
- Create: `src/renderer/controller/index.html`
- Create: `src/renderer/controller/main.tsx`
- Create: `src/renderer/controller/App.tsx`
- Create: `src/renderer/shared/theme.ts`

- [ ] **Step 1: Write `src/preload/controller.ts`**

```ts
import { contextBridge, ipcRenderer } from 'electron';
import { CHANNELS } from '../shared/ipc-contracts';

contextBridge.exposeInMainWorld('controllerApi', {
  sendChat: (text: string) => ipcRenderer.invoke(CHANNELS.ChatSend, { text }),
  start: () => ipcRenderer.invoke(CHANNELS.TransportStart, {}),
  pause: () => ipcRenderer.invoke(CHANNELS.TransportPause, {}),
  resume: () => ipcRenderer.invoke(CHANNELS.TransportResume, {}),
  stop: () => ipcRenderer.invoke(CHANNELS.TransportStop, {}),
  listRunbooks: () => ipcRenderer.invoke(CHANNELS.ListRunbooks, {}),
  onAgentText: (cb: (text: string) => void) =>
    ipcRenderer.on(CHANNELS.ChatAgentText, (_e, p) => cb(p.text)),
  onSystemEvent: (cb: (e: { text: string; level: string }) => void) =>
    ipcRenderer.on(CHANNELS.SystemEvent, (_e, p) => cb(p)),
  onStateUpdate: (cb: (s: any) => void) =>
    ipcRenderer.on(CHANNELS.StateUpdate, (_e, p) => cb(p)),
});
```

- [ ] **Step 2: Write `src/renderer/shared/theme.ts`**

```ts
export const theme = {
  bg: '#0f1115',
  panel: '#161922',
  border: '#252938',
  text: '#e8ecf3',
  textDim: '#8a93a8',
  accent: '#5b8def',
  good: '#56c596',
  warn: '#e7b04a',
  bad: '#e26d6d',
};
```

- [ ] **Step 3: Write `src/renderer/controller/index.html`**

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>agent_humanoide — Controller</title>
    <style>html, body, #root { height: 100%; margin: 0; background: #0f1115; color: #e8ecf3; font-family: -apple-system, system-ui, sans-serif; }</style>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="./main.tsx"></script>
  </body>
</html>
```

- [ ] **Step 4: Write `src/renderer/controller/main.tsx`**

```tsx
import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';

createRoot(document.getElementById('root')!).render(<App />);
```

- [ ] **Step 5: Write `src/renderer/controller/App.tsx`**

```tsx
import React from 'react';
import { theme } from '../shared/theme';

export function App() {
  return (
    <div style={{ height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', color: theme.textDim }}>
      Controller window — booted.
    </div>
  );
}
```

- [ ] **Step 6: Write `src/main/index.ts`**

```ts
import { app, BrowserWindow } from 'electron';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));

let controllerWin: BrowserWindow | null = null;

function createControllerWindow() {
  controllerWin = new BrowserWindow({
    width: 900,
    height: 700,
    title: 'agent_humanoide — Controller',
    backgroundColor: '#0f1115',
    webPreferences: {
      preload: resolve(__dirname, '../preload/controller.js'),
      contextIsolation: true,
      sandbox: false,
    },
  });

  const isDev = !!process.env['ELECTRON_RENDERER_URL'];
  if (isDev) {
    controllerWin.loadURL(`${process.env['ELECTRON_RENDERER_URL']}/src/renderer/controller/index.html`);
  } else {
    controllerWin.loadFile(resolve(__dirname, '../renderer/controller/index.html'));
  }
}

app.whenReady().then(() => {
  createControllerWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createControllerWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
```

- [ ] **Step 7: Run dev to verify**

Run: `pnpm dev`
Expected: Electron window opens with the text "Controller window — booted." Close the window with ⌘W.

- [ ] **Step 8: Commit**

```bash
git add src/main/index.ts src/preload/controller.ts src/renderer/
git commit -m "feat(shell): electron main + controller window booting"
```

---

### Task 7: Viewport window + IPC fan-out

**Files:**
- Modify: `src/main/index.ts` (add viewport window)
- Create: `src/preload/viewport.ts`
- Create: `src/renderer/viewport/index.html`
- Create: `src/renderer/viewport/main.tsx`
- Create: `src/renderer/viewport/App.tsx`
- Create: `src/renderer/shared/ipc-bridge.ts`

- [ ] **Step 1: Write `src/preload/viewport.ts`**

```ts
import { contextBridge, ipcRenderer } from 'electron';
import { CHANNELS } from '../shared/ipc-contracts';

contextBridge.exposeInMainWorld('viewportApi', {
  onNarrate: (cb: (text: string, verbatim: boolean) => void) =>
    ipcRenderer.on(CHANNELS.Narrate, (_e, p) => cb(p.text, p.verbatim)),
  onSurfaceSwitch: (cb: (surface: 'browser' | 'terminal') => void) =>
    ipcRenderer.on(CHANNELS.SurfaceSwitch, (_e, p) => cb(p.surface)),
  onTerminalData: (cb: (chunk: string) => void) =>
    ipcRenderer.on(CHANNELS.TerminalData, (_e, p) => cb(p.chunk)),
  sendTerminalInput: (chunk: string) => ipcRenderer.send(CHANNELS.TerminalInput, { chunk }),
});
```

- [ ] **Step 2: Write `src/renderer/viewport/index.html`**

```html
<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>agent_humanoide — Viewport</title>
    <style>html, body, #root { height: 100%; margin: 0; background: #0a0a0a; color: #e8ecf3; font-family: -apple-system, system-ui, sans-serif; overflow: hidden; }</style>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="./main.tsx"></script>
  </body>
</html>
```

- [ ] **Step 3: Write `src/renderer/viewport/main.tsx`**

```tsx
import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';

createRoot(document.getElementById('root')!).render(<App />);
```

- [ ] **Step 4: Write `src/renderer/viewport/App.tsx`**

```tsx
import React, { useEffect, useState } from 'react';

declare global {
  interface Window {
    viewportApi: {
      onNarrate: (cb: (text: string, verbatim: boolean) => void) => void;
      onSurfaceSwitch: (cb: (s: 'browser' | 'terminal') => void) => void;
      onTerminalData: (cb: (chunk: string) => void) => void;
      sendTerminalInput: (chunk: string) => void;
    };
  }
}

export function App() {
  const [caption, setCaption] = useState<{ text: string; verbatim: boolean } | null>(null);
  useEffect(() => {
    window.viewportApi.onNarrate((text, verbatim) => setCaption({ text, verbatim }));
  }, []);
  return (
    <div style={{ height: '100%', position: 'relative', background: '#0a0a0a' }}>
      <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#444' }}>
        Viewport — surface mounts here.
      </div>
      {caption && (
        <div style={{ position: 'absolute', bottom: 24, left: 24, right: 24, padding: '10px 16px', background: 'rgba(0,0,0,0.78)', color: '#fff', fontSize: 18, fontWeight: caption.verbatim ? 700 : 500, borderRadius: 6, lineHeight: 1.4 }}>
          {caption.text}
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 5: Write `src/renderer/shared/ipc-bridge.ts`**

```ts
// Lightweight typed bridge over window-exposed APIs. Renderers import
// from here so component code never touches `window.*Api` directly.

export function getControllerApi() {
  return (window as any).controllerApi as {
    sendChat: (text: string) => Promise<void>;
    start: () => Promise<void>;
    pause: () => Promise<void>;
    resume: () => Promise<void>;
    stop: () => Promise<void>;
    listRunbooks: () => Promise<Array<{ id: string; title: string; surface: string; path: string }>>;
    onAgentText: (cb: (text: string) => void) => void;
    onSystemEvent: (cb: (e: { text: string; level: string }) => void) => void;
    onStateUpdate: (cb: (s: any) => void) => void;
  };
}

export function getViewportApi() {
  return (window as any).viewportApi as {
    onNarrate: (cb: (text: string, verbatim: boolean) => void) => void;
    onSurfaceSwitch: (cb: (s: 'browser' | 'terminal') => void) => void;
    onTerminalData: (cb: (chunk: string) => void) => void;
    sendTerminalInput: (chunk: string) => void;
  };
}
```

- [ ] **Step 6: Modify `src/main/index.ts` — add viewport window**

Replace the entire file with:

```ts
import { app, BrowserWindow, ipcMain } from 'electron';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { CHANNELS } from '../shared/ipc-contracts';

const __dirname = dirname(fileURLToPath(import.meta.url));

let controllerWin: BrowserWindow | null = null;
let viewportWin: BrowserWindow | null = null;

function loadRenderer(win: BrowserWindow, name: 'controller' | 'viewport') {
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) {
    win.loadURL(`${devUrl}/src/renderer/${name}/index.html`);
  } else {
    win.loadFile(resolve(__dirname, `../renderer/${name}/index.html`));
  }
}

function createControllerWindow() {
  controllerWin = new BrowserWindow({
    width: 900,
    height: 700,
    title: 'agent_humanoide — Controller',
    backgroundColor: '#0f1115',
    webPreferences: {
      preload: resolve(__dirname, '../preload/controller.js'),
      contextIsolation: true,
      sandbox: false,
    },
  });
  loadRenderer(controllerWin, 'controller');
}

function createViewportWindow() {
  viewportWin = new BrowserWindow({
    width: 1280,
    height: 720,
    title: 'agent_humanoide — Viewport',
    backgroundColor: '#0a0a0a',
    webPreferences: {
      preload: resolve(__dirname, '../preload/viewport.js'),
      contextIsolation: true,
      sandbox: false,
    },
  });
  loadRenderer(viewportWin, 'viewport');
}

export function sendToController<T>(channel: string, payload: T): void {
  controllerWin?.webContents.send(channel, payload);
}

export function sendToViewport<T>(channel: string, payload: T): void {
  viewportWin?.webContents.send(channel, payload);
}

app.whenReady().then(() => {
  createControllerWindow();
  createViewportWindow();

  // Placeholder handlers — wired up in later tasks.
  ipcMain.handle(CHANNELS.ChatSend, async (_e, _payload) => undefined);
  ipcMain.handle(CHANNELS.TransportStart, async () => undefined);
  ipcMain.handle(CHANNELS.TransportPause, async () => undefined);
  ipcMain.handle(CHANNELS.TransportResume, async () => undefined);
  ipcMain.handle(CHANNELS.TransportStop, async () => undefined);
  ipcMain.handle(CHANNELS.ListRunbooks, async () => []);

  // Demo ping so we can verify the viewport caption renders.
  setTimeout(() => {
    sendToViewport(CHANNELS.Narrate, { text: 'Viewport is alive.', verbatim: false });
  }, 600);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createControllerWindow();
      createViewportWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
```

- [ ] **Step 7: Run dev to verify both windows**

Run: `pnpm dev`
Expected: Two windows open. Controller shows the placeholder text. Viewport shows the placeholder, then after ~600ms the bottom caption "Viewport is alive." appears.

- [ ] **Step 8: Commit**

```bash
git add src/main/index.ts src/preload/viewport.ts src/renderer/viewport/ src/renderer/shared/ipc-bridge.ts
git commit -m "feat(shell): viewport window + typed IPC bridge"
```

---

## Phase D — Surfaces (Tasks 8-10)

### Task 8: Terminal surface (node-pty + xterm.js)

**Files:**
- Create: `src/main/surfaces/terminal.ts`
- Create: `src/renderer/viewport/components/Terminal.tsx`
- Modify: `src/renderer/viewport/App.tsx`
- Modify: `src/main/index.ts` (wire pty)

- [ ] **Step 1: Write `src/main/surfaces/terminal.ts`**

```ts
import { spawn, IPty } from 'node-pty';

export interface TerminalControllerOptions {
  shell?: string;
  cwd?: string;
  cols?: number;
  rows?: number;
  onData: (chunk: string) => void;
  onExit?: (code: number) => void;
}

export class TerminalController {
  private pty: IPty | null = null;

  start(opts: TerminalControllerOptions): void {
    if (this.pty) return;
    const shell = opts.shell ?? process.env['SHELL'] ?? '/bin/zsh';
    this.pty = spawn(shell, [], {
      name: 'xterm-color',
      cols: opts.cols ?? 100,
      rows: opts.rows ?? 30,
      cwd: opts.cwd ?? process.env['HOME'],
      env: process.env as Record<string, string>,
    });
    this.pty.onData(chunk => opts.onData(chunk));
    if (opts.onExit) this.pty.onExit(({ exitCode }) => opts.onExit!(exitCode));
  }

  write(chunk: string): void {
    this.pty?.write(chunk);
  }

  resize(cols: number, rows: number): void {
    this.pty?.resize(cols, rows);
  }

  kill(): void {
    this.pty?.kill();
    this.pty = null;
  }
}
```

- [ ] **Step 2: Write `src/renderer/viewport/components/Terminal.tsx`**

```tsx
import React, { useEffect, useRef } from 'react';
import { Terminal as Xterm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { getViewportApi } from '../../shared/ipc-bridge';

export function TerminalView() {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!containerRef.current) return;
    const term = new Xterm({
      fontSize: 14,
      fontFamily: 'Menlo, monospace',
      theme: { background: '#0a0a0a', foreground: '#e8ecf3' },
      cursorBlink: true,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(containerRef.current);
    fit.fit();

    const api = getViewportApi();
    api.onTerminalData(chunk => term.write(chunk));
    term.onData(data => api.sendTerminalInput(data));

    const onResize = () => fit.fit();
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      term.dispose();
    };
  }, []);

  return <div ref={containerRef} style={{ position: 'absolute', inset: 0, padding: 12 }} />;
}
```

- [ ] **Step 3: Modify `src/renderer/viewport/App.tsx` — add surface switcher**

```tsx
import React, { useEffect, useState } from 'react';
import { TerminalView } from './components/Terminal';
import { getViewportApi } from '../shared/ipc-bridge';

export function App() {
  const [caption, setCaption] = useState<{ text: string; verbatim: boolean } | null>(null);
  const [surface, setSurface] = useState<'terminal' | 'browser'>('terminal');

  useEffect(() => {
    const api = getViewportApi();
    api.onNarrate((text, verbatim) => setCaption({ text, verbatim }));
    api.onSurfaceSwitch(s => setSurface(s));
  }, []);

  return (
    <div style={{ height: '100%', position: 'relative', background: '#0a0a0a' }}>
      {surface === 'terminal' ? (
        <TerminalView />
      ) : (
        <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#666' }}>
          Browser surface — host BrowserView is overlaid by main process.
        </div>
      )}
      {caption && (
        <div style={{ position: 'absolute', bottom: 24, left: 24, right: 24, padding: '10px 16px', background: 'rgba(0,0,0,0.78)', color: '#fff', fontSize: 18, fontWeight: caption.verbatim ? 700 : 500, borderRadius: 6, lineHeight: 1.4, zIndex: 10 }}>
          {caption.text}
        </div>
      )}
    </div>
  );
}
```

- [ ] **Step 4: Modify `src/main/index.ts` — wire pty**

Add after `createViewportWindow()` lives, inside `app.whenReady().then(...)`, before the placeholder handlers:

```ts
import { TerminalController } from './surfaces/terminal';

const terminal = new TerminalController();

terminal.start({
  onData: chunk => sendToViewport(CHANNELS.TerminalData, { chunk }),
});

ipcMain.on(CHANNELS.TerminalInput, (_e, payload: { chunk: string }) => {
  terminal.write(payload.chunk);
});
```

Also, immediately set the default surface to terminal so the renderer mounts xterm:

```ts
controllerWin!.webContents.once('did-finish-load', () => {
  sendToViewport(CHANNELS.SurfaceSwitch, { surface: 'terminal' });
});
```

- [ ] **Step 5: Run dev and verify**

Run: `pnpm dev`
Expected: Viewport window shows a working terminal. Type `ls` + Enter; you see the output of `ls` in your home directory.

- [ ] **Step 6: Commit**

```bash
git add src/main/surfaces/terminal.ts src/renderer/viewport/ src/main/index.ts
git commit -m "feat(surfaces): node-pty terminal wired through xterm.js viewport"
```

---

### Task 9: Browser surface (BrowserView + CDP debugger)

**Files:**
- Create: `src/main/surfaces/browser.ts`
- Modify: `src/main/index.ts` (wire browser surface)

- [ ] **Step 1: Write `src/main/surfaces/browser.ts`**

```ts
import { BrowserWindow, BrowserView } from 'electron';

export interface BrowserClickByText {
  visibleText: string;
}
export interface BrowserClickBySelector {
  selector: string;
}
export type BrowserClickTarget = BrowserClickByText | BrowserClickBySelector;

export class BrowserController {
  private view: BrowserView | null = null;
  private host: BrowserWindow | null = null;

  attach(host: BrowserWindow): void {
    if (this.view) return;
    this.host = host;
    this.view = new BrowserView({ webPreferences: { contextIsolation: true } });
    host.setBrowserView(this.view);
    this.resizeToHost();
    host.on('resize', () => this.resizeToHost());
    this.view.webContents.debugger.attach('1.3');
  }

  private resizeToHost(): void {
    if (!this.view || !this.host) return;
    const { width, height } = this.host.getBounds();
    // leave room for the narration bar (~80px from bottom)
    this.view.setBounds({ x: 0, y: 0, width, height: Math.max(0, height - 0) });
    this.view.setAutoResize({ width: true, height: true });
  }

  setVisible(visible: boolean): void {
    if (!this.view || !this.host) return;
    if (visible) {
      this.host.setBrowserView(this.view);
      this.resizeToHost();
    } else {
      this.host.setBrowserView(null);
    }
  }

  async goto(url: string): Promise<void> {
    if (!this.view) throw new Error('Browser surface not attached');
    await this.view.webContents.loadURL(url);
  }

  async resolveTarget(target: BrowserClickTarget): Promise<{ x: number; y: number }> {
    if (!this.view) throw new Error('Browser surface not attached');
    const wc = this.view.webContents;
    const expr = 'selector' in target
      ? `(() => {
           const el = document.querySelector(${JSON.stringify(target.selector)});
           if (!el) return null;
           const r = el.getBoundingClientRect();
           return { x: r.left + r.width/2, y: r.top + r.height/2 };
         })()`
      : `(() => {
           const t = ${JSON.stringify(target.visibleText)}.toLowerCase();
           const all = Array.from(document.querySelectorAll('button, a, [role=button], input[type=submit]'));
           const found = all.find(el => (el.textContent || '').trim().toLowerCase().includes(t));
           if (!found) return null;
           const r = found.getBoundingClientRect();
           return { x: r.left + r.width/2, y: r.top + r.height/2 };
         })()`;
    const result = await wc.executeJavaScript(expr, true);
    if (!result) throw new Error(`Click target not found: ${JSON.stringify(target)}`);
    return result;
  }

  async dispatchClickAt(x: number, y: number): Promise<void> {
    if (!this.view) throw new Error('Browser surface not attached');
    const dbg = this.view.webContents.debugger;
    await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await dbg.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }

  async typeChar(char: string): Promise<void> {
    if (!this.view) throw new Error('Browser surface not attached');
    const dbg = this.view.webContents.debugger;
    await dbg.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', text: char });
    await dbg.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', text: char });
  }

  async focus(selector: string): Promise<void> {
    if (!this.view) throw new Error('Browser surface not attached');
    await this.view.webContents.executeJavaScript(
      `document.querySelector(${JSON.stringify(selector)})?.focus()`,
      true,
    );
  }

  async waitFor(condition: { selector?: string; text?: string }, timeoutMs: number): Promise<void> {
    if (!this.view) throw new Error('Browser surface not attached');
    const start = Date.now();
    const expr = condition.selector
      ? `!!document.querySelector(${JSON.stringify(condition.selector)})`
      : `document.body.innerText.toLowerCase().includes(${JSON.stringify((condition.text ?? '').toLowerCase())})`;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      const ok = await this.view.webContents.executeJavaScript(expr, true);
      if (ok) return;
      if (Date.now() - start > timeoutMs) throw new Error('waitFor timed out');
      await new Promise(r => setTimeout(r, 100));
    }
  }

  async screenshot(): Promise<Buffer> {
    if (!this.view) throw new Error('Browser surface not attached');
    const img = await this.view.webContents.capturePage();
    return img.toPNG();
  }

  async injectCursorOverlay(): Promise<void> {
    if (!this.view) throw new Error('Browser surface not attached');
    const js = `
      (function() {
        if (window.__humanoideCursor) return;
        const el = document.createElement('div');
        el.id = '__humanoide_cursor';
        Object.assign(el.style, {
          position: 'fixed', width: '20px', height: '20px', pointerEvents: 'none',
          zIndex: 2147483647, transform: 'translate(-2px, -2px)',
          background: 'radial-gradient(circle, rgba(91,141,239,1) 0%, rgba(91,141,239,0.2) 60%, transparent 70%)',
          borderRadius: '50%', left: '0px', top: '0px', transition: 'none',
        });
        document.documentElement.appendChild(el);
        window.__humanoideCursor = el;
        window.__humanoideCursorMove = (x, y) => { el.style.left = x + 'px'; el.style.top = y + 'px'; };
      })();
    `;
    await this.view.webContents.executeJavaScript(js, true);
  }

  async moveCursorTo(x: number, y: number): Promise<void> {
    if (!this.view) throw new Error('Browser surface not attached');
    await this.view.webContents.executeJavaScript(
      `window.__humanoideCursorMove && window.__humanoideCursorMove(${x}, ${y})`,
      true,
    );
  }
}
```

- [ ] **Step 2: Modify `src/main/index.ts` — wire browser surface**

After the `terminal` setup block, add:

```ts
import { BrowserController } from './surfaces/browser';

const browser = new BrowserController();
browser.attach(viewportWin!);
browser.setVisible(false); // default surface is terminal

// expose surface objects to later wiring (mcp tools will reach for them
// via a module-level registry — covered in Task 14)
export const surfaces = { terminal, browser };
```

Also, when switching surfaces, the renderer needs to know AND the BrowserView attach must toggle. Update the line that sends the default surface switch to instead route via a helper. Add at module scope:

```ts
let currentSurface: 'terminal' | 'browser' = 'terminal';
export function switchSurface(s: 'terminal' | 'browser') {
  currentSurface = s;
  browser.setVisible(s === 'browser');
  sendToViewport(CHANNELS.SurfaceSwitch, { surface: s });
}
export function getCurrentSurface() { return currentSurface; }
```

Replace the earlier one-shot `SurfaceSwitch` send with:

```ts
controllerWin!.webContents.once('did-finish-load', () => switchSurface('terminal'));
```

- [ ] **Step 3: Add a quick manual smoke-test in main**

Temporarily add (right after `browser.attach(...)`) to verify navigation works:

```ts
setTimeout(async () => {
  switchSurface('browser');
  await browser.goto('https://example.com');
  await browser.injectCursorOverlay();
  await browser.moveCursorTo(200, 200);
}, 1500);
```

- [ ] **Step 4: Run dev and verify**

Run: `pnpm dev`
Expected: Viewport starts as terminal. After ~1.5s switches to a browser showing `example.com` with the blue cursor dot at (200, 200). Remove the smoke-test block when done.

- [ ] **Step 5: Remove the smoke-test block**

Delete the `setTimeout` you added in Step 3.

- [ ] **Step 6: Commit**

```bash
git add src/main/surfaces/browser.ts src/main/index.ts
git commit -m "feat(surfaces): BrowserView + CDP debugger controller with cursor overlay"
```

---

### Task 10: Performer wrapping pacing around surface actions

**Files:**
- Create: `src/main/performer/performer.ts`
- Create: `tests/performer.test.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/performer.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';
import { Performer } from '../src/main/performer/performer';

function makeBrowserStub() {
  const typed: string[] = [];
  const moves: Array<[number, number]> = [];
  return {
    typed,
    moves,
    async resolveTarget() { return { x: 100, y: 100 }; },
    async injectCursorOverlay() {},
    async moveCursorTo(x: number, y: number) { moves.push([x, y]); },
    async dispatchClickAt() {},
    async focus() {},
    async typeChar(c: string) { typed.push(c); },
  };
}

describe('Performer', () => {
  it('paces typing one char at a time', async () => {
    const browser: any = makeBrowserStub();
    const p = new Performer({ browser, charDelayMs: 0, cursorDurationMs: 0 });
    await p.browserType('input', 'hi');
    expect(browser.typed).toEqual(['h', 'i']);
  });

  it('tweens cursor before click', async () => {
    const browser: any = makeBrowserStub();
    const p = new Performer({ browser, charDelayMs: 0, cursorDurationMs: 30 });
    await p.browserClick({ selector: 'button' });
    expect(browser.moves.length).toBeGreaterThan(1);
    const last = browser.moves[browser.moves.length - 1];
    expect(last).toEqual([100, 100]);
  });

  it('halts typing when paused', async () => {
    const browser: any = makeBrowserStub();
    const p = new Performer({ browser, charDelayMs: 5, cursorDurationMs: 0 });
    setTimeout(() => p.pause(), 8);
    const result = await p.browserType('input', 'abcdefghij');
    expect(result.aborted).toBe(true);
    expect(browser.typed.length).toBeLessThan(10);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test tests/performer.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write `src/main/performer/performer.ts`**

```ts
import { typeWithPacing, tweenCursor } from './pacing';

interface BrowserLike {
  resolveTarget(t: any): Promise<{ x: number; y: number }>;
  injectCursorOverlay(): Promise<void>;
  moveCursorTo(x: number, y: number): Promise<void>;
  dispatchClickAt(x: number, y: number): Promise<void>;
  focus(selector: string): Promise<void>;
  typeChar(char: string): Promise<void>;
}

interface TerminalLike {
  write(chunk: string): void;
}

export interface PerformerOptions {
  browser?: BrowserLike;
  terminal?: TerminalLike;
  charDelayMs?: number;
  cursorDurationMs?: number;
}

export class Performer {
  private opts: Required<Omit<PerformerOptions, 'browser' | 'terminal'>> & {
    browser?: BrowserLike;
    terminal?: TerminalLike;
  };
  private abortController: AbortController = new AbortController();
  private paused = false;
  private lastCursor = { x: 0, y: 0 };

  constructor(opts: PerformerOptions) {
    this.opts = {
      charDelayMs: opts.charDelayMs ?? 55,
      cursorDurationMs: opts.cursorDurationMs ?? 650,
      browser: opts.browser,
      terminal: opts.terminal,
    };
  }

  get signal(): AbortSignal {
    return this.abortController.signal;
  }

  pause(): void {
    this.paused = true;
    this.abortController.abort();
  }

  resume(): void {
    if (!this.paused) return;
    this.paused = false;
    this.abortController = new AbortController();
  }

  isPaused(): boolean {
    return this.paused;
  }

  async browserType(selector: string, text: string) {
    if (!this.opts.browser) throw new Error('No browser surface');
    await this.opts.browser.focus(selector);
    return typeWithPacing(text, {
      delayMs: this.opts.charDelayMs,
      signal: this.signal,
      onChar: c => this.opts.browser!.typeChar(c),
    });
  }

  async browserClick(target: { selector?: string; text?: string }) {
    if (!this.opts.browser) throw new Error('No browser surface');
    await this.opts.browser.injectCursorOverlay();
    const tgt = await this.opts.browser.resolveTarget(
      target.selector ? { selector: target.selector } : { visibleText: target.text! },
    );
    await tweenCursor({
      fromX: this.lastCursor.x,
      fromY: this.lastCursor.y,
      toX: tgt.x,
      toY: tgt.y,
      durationMs: this.opts.cursorDurationMs,
      signal: this.signal,
      onFrame: (x, y) => this.opts.browser!.moveCursorTo(x, y),
    });
    this.lastCursor = tgt;
    await this.opts.browser.dispatchClickAt(tgt.x, tgt.y);
  }

  async terminalType(text: string, withEnter: boolean) {
    if (!this.opts.terminal) throw new Error('No terminal surface');
    const result = await typeWithPacing(text, {
      delayMs: this.opts.charDelayMs,
      signal: this.signal,
      onChar: c => this.opts.terminal!.write(c),
    });
    if (!result.aborted && withEnter) this.opts.terminal.write('\r');
    return result;
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test tests/performer.test.ts`
Expected: 3 tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/main/performer/performer.ts tests/performer.test.ts
git commit -m "feat(performer): orchestrate paced typing, cursor tween, and click on browser/terminal"
```

---

## Phase E — Controller UI (Tasks 11-13)

### Task 11: Controller chat panel + event log

**Files:**
- Create: `src/renderer/controller/components/ChatPanel.tsx`
- Modify: `src/renderer/controller/App.tsx`

- [ ] **Step 1: Write `src/renderer/controller/components/ChatPanel.tsx`**

```tsx
import React, { useEffect, useRef, useState } from 'react';
import { getControllerApi } from '../../shared/ipc-bridge';
import { theme } from '../../shared/theme';

type Msg =
  | { kind: 'user'; text: string }
  | { kind: 'agent'; text: string }
  | { kind: 'system'; text: string; level: 'tool' | 'state' | 'error' };

export function ChatPanel() {
  const [messages, setMessages] = useState<Msg[]>([]);
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const api = getControllerApi();
    api.onAgentText(text => setMessages(prev => [...prev, { kind: 'agent', text }]));
    api.onSystemEvent(e =>
      setMessages(prev => [...prev, { kind: 'system', text: e.text, level: (e.level as any) ?? 'tool' }]),
    );
  }, []);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages]);

  const send = () => {
    const text = draft.trim();
    if (!text) return;
    setMessages(prev => [...prev, { kind: 'user', text }]);
    getControllerApi().sendChat(text);
    setDraft('');
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div ref={listRef} style={{ flex: 1, overflowY: 'auto', padding: 12 }}>
        {messages.map((m, i) => (
          <MessageRow key={i} msg={m} />
        ))}
      </div>
      <div style={{ borderTop: `1px solid ${theme.border}`, padding: 8, display: 'flex', gap: 8 }}>
        <input
          value={draft}
          onChange={e => setDraft(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && send()}
          placeholder="steer the demo…"
          style={{ flex: 1, padding: '8px 10px', background: theme.bg, color: theme.text, border: `1px solid ${theme.border}`, borderRadius: 6 }}
        />
        <button
          onClick={send}
          style={{ padding: '8px 14px', background: theme.accent, color: '#fff', border: 'none', borderRadius: 6, cursor: 'pointer' }}
        >
          Send
        </button>
      </div>
    </div>
  );
}

function MessageRow({ msg }: { msg: Msg }) {
  if (msg.kind === 'user') {
    return <div style={{ marginBottom: 8, color: theme.text }}><b>you:</b> {msg.text}</div>;
  }
  if (msg.kind === 'agent') {
    return <div style={{ marginBottom: 8, color: theme.text }}><b style={{ color: theme.accent }}>agent:</b> {msg.text}</div>;
  }
  const color = msg.level === 'error' ? theme.bad : msg.level === 'state' ? theme.warn : theme.textDim;
  const prefix = msg.level === 'error' ? '⚠' : msg.level === 'state' ? '●' : '▸';
  return <div style={{ marginBottom: 6, color, fontStyle: 'italic', fontSize: 13 }}>{prefix} {msg.text}</div>;
}
```

- [ ] **Step 2: Modify `src/renderer/controller/App.tsx`**

Replace with:

```tsx
import React from 'react';
import { theme } from '../shared/theme';
import { ChatPanel } from './components/ChatPanel';

export function App() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: theme.bg, color: theme.text }}>
      <div style={{ flex: 1, minHeight: 0 }}>
        <ChatPanel />
      </div>
    </div>
  );
}
```

- [ ] **Step 3: Manual verify**

Run: `pnpm dev`
Expected: Controller shows the chat input and an empty message list. Type "hello" + Enter; it appears as your message. (No agent reply yet — that's wired in later tasks.)

- [ ] **Step 4: Commit**

```bash
git add src/renderer/controller/
git commit -m "feat(controller): chat panel with three event types and input"
```

---

### Task 12: Controller top bar (picker, transport, state pill)

**Files:**
- Create: `src/renderer/controller/components/TopBar.tsx`
- Modify: `src/renderer/controller/App.tsx`
- Modify: `src/main/index.ts` (real runbook listing handler)
- Create: `src/main/runbook/loader.ts`

- [ ] **Step 1: Write `src/main/runbook/loader.ts`**

```ts
import { readdir, readFile } from 'node:fs/promises';
import { join, resolve, extname } from 'node:path';
import matter from 'gray-matter';
import type { RunbookFrontmatter } from './types';

export interface RunbookListItem {
  id: string;
  title: string;
  surface: 'terminal' | 'browser';
  duration?: string;
  path: string;
}

export async function listRunbooks(dir: string): Promise<RunbookListItem[]> {
  const abs = resolve(dir);
  let entries: string[] = [];
  try {
    entries = await readdir(abs);
  } catch {
    return [];
  }
  const items: RunbookListItem[] = [];
  for (const entry of entries) {
    if (extname(entry) !== '.md') continue;
    const path = join(abs, entry);
    try {
      const raw = await readFile(path, 'utf8');
      const { data } = matter(raw);
      const fm = data as RunbookFrontmatter;
      if (!fm?.id || !fm?.title || !fm?.surface) continue;
      items.push({ id: fm.id, title: fm.title, surface: fm.surface, duration: fm.duration, path });
    } catch {
      continue;
    }
  }
  return items;
}

export async function loadRunbookById(dir: string, id: string): Promise<{ raw: string; path: string }> {
  const list = await listRunbooks(dir);
  const found = list.find(r => r.id === id);
  if (!found) throw new Error(`Runbook not found: ${id}`);
  const raw = await readFile(found.path, 'utf8');
  return { raw, path: found.path };
}
```

- [ ] **Step 2: Write `src/renderer/controller/components/TopBar.tsx`**

```tsx
import React, { useEffect, useState } from 'react';
import { getControllerApi } from '../../shared/ipc-bridge';
import { theme } from '../../shared/theme';

type RunbookItem = { id: string; title: string; surface: string; path: string };
type Status = 'idle' | 'starting' | 'running' | 'paused' | 'stopped' | 'done' | 'errored';

export function TopBar() {
  const [runbooks, setRunbooks] = useState<RunbookItem[]>([]);
  const [selected, setSelected] = useState<string>('');
  const [status, setStatus] = useState<Status>('idle');
  const [step, setStep] = useState<{ current?: number; total?: number }>({});

  useEffect(() => {
    const api = getControllerApi();
    api.listRunbooks().then(rs => {
      setRunbooks(rs);
      if (rs.length > 0 && !selected) setSelected(rs[0].id);
    });
    api.onStateUpdate(s => {
      setStatus(s.status);
      setStep({ current: s.currentStep, total: s.totalSteps });
    });
  }, []);

  const api = getControllerApi();
  const start = () => api.start();
  const pause = () => api.pause();
  const resume = () => api.resume();
  const stop = () => api.stop();

  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 14px', borderBottom: `1px solid ${theme.border}`, background: theme.panel }}>
      <div style={{ fontWeight: 700, color: theme.text }}>agent_humanoide</div>
      <div style={{ flex: 0, marginLeft: 8 }}>
        <select
          value={selected}
          onChange={e => setSelected(e.target.value)}
          style={{ padding: '6px 8px', background: theme.bg, color: theme.text, border: `1px solid ${theme.border}`, borderRadius: 6 }}
        >
          {runbooks.length === 0 && <option value="">no runbooks found</option>}
          {runbooks.map(r => (
            <option key={r.id} value={r.id}>{r.title}</option>
          ))}
        </select>
      </div>
      <div style={{ display: 'flex', gap: 6, marginLeft: 8 }}>
        <Btn label="▶ Start" onClick={start} disabled={status === 'running' || status === 'starting'} />
        {status === 'paused'
          ? <Btn label="▶ Resume" onClick={resume} />
          : <Btn label="⏸ Pause" onClick={pause} disabled={status !== 'running'} />}
        <Btn label="⏹ Stop" onClick={stop} disabled={status !== 'running' && status !== 'paused'} />
      </div>
      <div style={{ marginLeft: 'auto', display: 'flex', gap: 16, alignItems: 'center' }}>
        {step.current !== undefined && step.total !== undefined && (
          <span style={{ color: theme.textDim, fontSize: 13 }}>Step {step.current + 1}/{step.total}</span>
        )}
        <StatusPill status={status} />
      </div>
    </div>
  );
}

function Btn({ label, onClick, disabled }: { label: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      style={{ padding: '6px 12px', background: disabled ? theme.border : theme.accent, color: '#fff', border: 'none', borderRadius: 6, cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.6 : 1 }}
    >
      {label}
    </button>
  );
}

function StatusPill({ status }: { status: Status }) {
  const colors: Record<Status, { bg: string; fg: string }> = {
    idle:     { bg: '#252938', fg: '#8a93a8' },
    starting: { bg: '#3a3168', fg: '#cfc3ff' },
    running:  { bg: '#1e4a2e', fg: '#9fe0b3' },
    paused:   { bg: '#5a4a1a', fg: '#ffd17f' },
    stopped:  { bg: '#3a3a3a', fg: '#cccccc' },
    done:     { bg: '#1e4a2e', fg: '#9fe0b3' },
    errored:  { bg: '#5a1f1f', fg: '#ff9c9c' },
  };
  const c = colors[status];
  return (
    <span style={{ background: c.bg, color: c.fg, padding: '4px 10px', borderRadius: 12, fontSize: 12 }}>● {status}</span>
  );
}
```

- [ ] **Step 3: Modify `src/renderer/controller/App.tsx`**

Replace with:

```tsx
import React from 'react';
import { theme } from '../shared/theme';
import { ChatPanel } from './components/ChatPanel';
import { TopBar } from './components/TopBar';

export function App() {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', background: theme.bg, color: theme.text }}>
      <TopBar />
      <div style={{ flex: 1, minHeight: 0 }}>
        <ChatPanel />
      </div>
    </div>
  );
}
```

- [ ] **Step 4: Modify `src/main/index.ts` — replace placeholder ListRunbooks handler**

Find the line `ipcMain.handle(CHANNELS.ListRunbooks, async () => []);` and replace with:

```ts
import { listRunbooks } from './runbook/loader';

const runbooksDir = process.env['RUNBOOKS_DIR']
  ? resolve(process.cwd(), process.env['RUNBOOKS_DIR'])
  : resolve(process.cwd(), 'runbooks');

ipcMain.handle(CHANNELS.ListRunbooks, async () => listRunbooks(runbooksDir));
```

- [ ] **Step 5: Manual verify**

Create a placeholder runbook file at `runbooks/_smoketest.md`:

```markdown
---
id: smoketest
title: Smoketest runbook
surface: browser
duration: ~10s
---

## Step 1 — Nothing
Do nothing.
```

Run: `pnpm dev`
Expected: Controller's top bar shows the dropdown with "Smoketest runbook" selected, status pill says "idle". Click Start/Pause/Stop — nothing yet, but no errors.

- [ ] **Step 6: Commit**

```bash
git add src/main/runbook/loader.ts src/renderer/controller/ src/main/index.ts runbooks/_smoketest.md
git commit -m "feat(controller): top bar with runbook picker, transport, and state pill"
```

---

### Task 13: Wire transport buttons through the state machine

**Files:**
- Modify: `src/main/index.ts`

- [ ] **Step 1: Modify `src/main/index.ts`**

Add at the top with other imports:

```ts
import { DemoStateMachine } from './performer/state';
```

After `const browser = new BrowserController(); browser.attach(viewportWin!);` add:

```ts
const stateMachine = new DemoStateMachine();
stateMachine.subscribe(snap => sendToController(CHANNELS.StateUpdate, snap));
```

Replace the four transport handlers (`TransportStart`, `TransportPause`, `TransportResume`, `TransportStop`) with:

```ts
ipcMain.handle(CHANNELS.TransportStart, async () => {
  stateMachine.dispatch({ type: 'start' });
  // For now, immediately mark ready — task 19 will gate this on CLI subprocess
  stateMachine.dispatch({ type: 'ready' });
});
ipcMain.handle(CHANNELS.TransportPause, async () => {
  stateMachine.dispatch({ type: 'pause' });
});
ipcMain.handle(CHANNELS.TransportResume, async () => {
  stateMachine.dispatch({ type: 'resume' });
});
ipcMain.handle(CHANNELS.TransportStop, async () => {
  stateMachine.dispatch({ type: 'stop' });
});
```

- [ ] **Step 2: Manual verify**

Run: `pnpm dev`
Expected: Clicking Start moves the state pill: idle → starting → running. Clicking Pause moves it to paused. Resume → running. Stop → stopped. Clicking Start again from stopped works.

- [ ] **Step 3: Commit**

```bash
git add src/main/index.ts
git commit -m "feat(state): transport buttons drive state machine, pill reflects status"
```

---

## Phase F — MCP Server + Tools (Tasks 14-17)

### Task 14: MCP server skeleton + registry

**Files:**
- Create: `src/main/mcp/server.ts`
- Create: `src/main/mcp/registry.ts`
- Create: `tests/mcp-server.test.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/mcp-server.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { ToolRegistry } from '../src/main/mcp/registry';
import { z } from 'zod';

describe('ToolRegistry', () => {
  it('registers a tool and exposes its schema', () => {
    const reg = new ToolRegistry();
    reg.register({
      name: 'narrate',
      description: 'Show a caption',
      inputSchema: z.object({ text: z.string() }),
      handler: async ({ text }) => ({ ok: true, text }),
    });
    expect(reg.list().map(t => t.name)).toEqual(['narrate']);
  });

  it('invokes a registered handler with validated input', async () => {
    const reg = new ToolRegistry();
    reg.register({
      name: 'echo',
      description: 'echo',
      inputSchema: z.object({ msg: z.string() }),
      handler: async ({ msg }) => ({ value: msg }),
    });
    const result = await reg.invoke('echo', { msg: 'hi' });
    expect(result).toEqual({ value: 'hi' });
  });

  it('rejects invalid input', async () => {
    const reg = new ToolRegistry();
    reg.register({
      name: 'echo',
      description: 'echo',
      inputSchema: z.object({ msg: z.string() }),
      handler: async ({ msg }) => ({ value: msg }),
    });
    await expect(reg.invoke('echo', { msg: 123 } as any)).rejects.toThrow();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test tests/mcp-server.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write `src/main/mcp/registry.ts`**

```ts
import { z } from 'zod';

export interface ToolDefinition<I extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string;
  description: string;
  inputSchema: I;
  handler: (input: z.infer<I>) => Promise<unknown>;
}

export class ToolRegistry {
  private tools = new Map<string, ToolDefinition>();

  register<I extends z.ZodTypeAny>(def: ToolDefinition<I>): void {
    this.tools.set(def.name, def as ToolDefinition);
  }

  list(): ToolDefinition[] {
    return Array.from(this.tools.values());
  }

  async invoke(name: string, rawInput: unknown): Promise<unknown> {
    const tool = this.tools.get(name);
    if (!tool) throw new Error(`Unknown tool: ${name}`);
    const parsed = tool.inputSchema.parse(rawInput);
    return tool.handler(parsed);
  }
}
```

- [ ] **Step 4: Write `src/main/mcp/server.ts`**

```ts
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { zodToJsonSchema } from './zod-json-schema';
import type { ToolRegistry } from './registry';

export async function startMcpServer(registry: ToolRegistry): Promise<Server> {
  const server = new Server(
    { name: 'agent-humanoide', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: registry.list().map(t => ({
      name: t.name,
      description: t.description,
      inputSchema: zodToJsonSchema(t.inputSchema),
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async req => {
    const result = await registry.invoke(req.params.name, req.params.arguments ?? {});
    return {
      content: [{ type: 'text', text: JSON.stringify(result) }],
    };
  });

  const transport = new StdioServerTransport();
  await server.connect(transport);
  return server;
}
```

- [ ] **Step 5: Write `src/main/mcp/zod-json-schema.ts`**

A minimal zod→JSON Schema converter that covers the shapes we use (object, string, number, boolean, optional, enum):

```ts
import { z, ZodTypeAny } from 'zod';

export function zodToJsonSchema(schema: ZodTypeAny): Record<string, unknown> {
  if (schema instanceof z.ZodObject) {
    const shape = schema._def.shape();
    const properties: Record<string, unknown> = {};
    const required: string[] = [];
    for (const [key, value] of Object.entries(shape) as [string, ZodTypeAny][]) {
      properties[key] = zodToJsonSchema(value);
      if (!value.isOptional()) required.push(key);
    }
    return { type: 'object', properties, required };
  }
  if (schema instanceof z.ZodString) return { type: 'string' };
  if (schema instanceof z.ZodNumber) return { type: 'number' };
  if (schema instanceof z.ZodBoolean) return { type: 'boolean' };
  if (schema instanceof z.ZodEnum) return { type: 'string', enum: schema._def.values };
  if (schema instanceof z.ZodOptional) return zodToJsonSchema(schema._def.innerType);
  if (schema instanceof z.ZodDefault) return zodToJsonSchema(schema._def.innerType);
  if (schema instanceof z.ZodRecord) return { type: 'object' };
  return {};
}
```

- [ ] **Step 6: Run tests to verify they pass**

Run: `pnpm test tests/mcp-server.test.ts`
Expected: 3 tests pass.

- [ ] **Step 7: Commit**

```bash
git add src/main/mcp/ tests/mcp-server.test.ts
git commit -m "feat(mcp): tool registry + stdio server scaffold"
```

---

### Task 15: MCP tools — narrate, pause, surface, chat_post, step_marker, end_demo

**Files:**
- Create: `src/main/mcp/tools/narrate.ts`
- Create: `src/main/mcp/tools/pause.ts`
- Create: `src/main/mcp/tools/surface.ts`
- Create: `src/main/mcp/tools/chat-post.ts`
- Create: `src/main/mcp/tools/step-marker.ts`
- Create: `src/main/mcp/tools/end-demo.ts`
- Create: `src/main/mcp/context.ts`
- Create: `tests/mcp-tools-narrative.test.ts`

- [ ] **Step 1: Write `src/main/mcp/context.ts`**

```ts
import type { Performer } from '../performer/performer';
import type { DemoStateMachine } from '../performer/state';
import type { BrowserController } from '../surfaces/browser';
import type { TerminalController } from '../surfaces/terminal';

export interface ToolContext {
  performer: Performer;
  stateMachine: DemoStateMachine;
  browser: BrowserController;
  terminal: TerminalController;
  sendToController: (channel: string, payload: unknown) => void;
  sendToViewport: (channel: string, payload: unknown) => void;
  switchSurface: (s: 'terminal' | 'browser') => void;
  CHANNELS: Record<string, string>;
  sleep: (ms: number) => Promise<void>;
}
```

- [ ] **Step 2: Write `src/main/mcp/tools/narrate.ts`**

```ts
import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

export function narrateTools(ctx: ToolContext): ToolDefinition[] {
  return [
    {
      name: 'narrate',
      description: 'Show a free-form narration caption on the viewport and log it to chat.',
      inputSchema: z.object({ text: z.string().min(1) }),
      handler: async ({ text }) => {
        ctx.sendToViewport(ctx.CHANNELS.Narrate, { text, verbatim: false });
        ctx.sendToController(ctx.CHANNELS.SystemEvent, { text: `narrate("${truncate(text)}")`, level: 'tool' });
        return { ok: true };
      },
    },
    {
      name: 'narrate_verbatim',
      description: 'Show a verbatim caption from a `say` block. Must be used in order for `say` blocks.',
      inputSchema: z.object({ text: z.string().min(1) }),
      handler: async ({ text }) => {
        ctx.sendToViewport(ctx.CHANNELS.Narrate, { text, verbatim: true });
        ctx.sendToController(ctx.CHANNELS.SystemEvent, { text: `narrate_verbatim("${truncate(text)}")`, level: 'tool' });
        return { ok: true };
      },
    },
  ];
}

function truncate(s: string, n = 80): string {
  return s.length > n ? s.slice(0, n) + '…' : s;
}
```

- [ ] **Step 3: Write `src/main/mcp/tools/pause.ts`**

```ts
import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

export function pauseTool(ctx: ToolContext): ToolDefinition {
  return {
    name: 'pause',
    description: 'Pause for the given number of milliseconds (dramatic effect).',
    inputSchema: z.object({ ms: z.number().int().min(0).max(60000) }),
    handler: async ({ ms }) => {
      await ctx.sleep(ms);
      return { ok: true };
    },
  };
}
```

- [ ] **Step 4: Write `src/main/mcp/tools/surface.ts`**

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
      ctx.sendToController(ctx.CHANNELS.SystemEvent, { text: `switch_surface(${surface})`, level: 'tool' });
      return { ok: true };
    },
  };
}
```

- [ ] **Step 5: Write `src/main/mcp/tools/chat-post.ts`**

```ts
import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

export function chatPostTool(ctx: ToolContext): ToolDefinition {
  return {
    name: 'chat_post',
    description: 'Post a message in the Controller chat panel (separate from on-viewport narration).',
    inputSchema: z.object({ text: z.string().min(1) }),
    handler: async ({ text }) => {
      ctx.sendToController(ctx.CHANNELS.ChatAgentText, { text });
      return { ok: true };
    },
  };
}
```

- [ ] **Step 6: Write `src/main/mcp/tools/step-marker.ts`**

```ts
import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

export function stepMarkerTool(ctx: ToolContext): ToolDefinition {
  return {
    name: 'step_marker',
    description: 'Mark the start of a step. Used to drive the "Step N of M" indicator.',
    inputSchema: z.object({ index: z.number().int().min(0), total: z.number().int().min(1) }),
    handler: async ({ index, total }) => {
      ctx.stateMachine.dispatch({ type: 'step', index, total });
      ctx.sendToController(ctx.CHANNELS.SystemEvent, { text: `step ${index + 1}/${total}`, level: 'state' });
      return { ok: true };
    },
  };
}
```

- [ ] **Step 7: Write `src/main/mcp/tools/end-demo.ts`**

```ts
import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

export function endDemoTool(ctx: ToolContext): ToolDefinition {
  return {
    name: 'end_demo',
    description: 'Finish the demo and return to idle. Accepts an optional summary shown in chat.',
    inputSchema: z.object({ summary: z.string().optional() }),
    handler: async ({ summary }) => {
      if (summary) ctx.sendToController(ctx.CHANNELS.ChatAgentText, { text: summary });
      ctx.stateMachine.dispatch({ type: 'end' });
      ctx.sendToController(ctx.CHANNELS.SystemEvent, { text: 'demo ended', level: 'state' });
      return { ok: true };
    },
  };
}
```

- [ ] **Step 8: Write the failing test**

Create `tests/mcp-tools-narrative.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';
import { ToolRegistry } from '../src/main/mcp/registry';
import { narrateTools } from '../src/main/mcp/tools/narrate';
import { chatPostTool } from '../src/main/mcp/tools/chat-post';
import { surfaceTool } from '../src/main/mcp/tools/surface';

function makeCtx() {
  const controllerEvents: Array<[string, any]> = [];
  const viewportEvents: Array<[string, any]> = [];
  let switched: 'terminal' | 'browser' | null = null;
  return {
    ctx: {
      sendToController: (ch: string, p: any) => controllerEvents.push([ch, p]),
      sendToViewport: (ch: string, p: any) => viewportEvents.push([ch, p]),
      switchSurface: (s: 'terminal' | 'browser') => { switched = s; },
      CHANNELS: { Narrate: 'viewport:narrate', SystemEvent: 'controller:system-event', ChatAgentText: 'controller:chat:agent-text' },
      sleep: async () => {},
      performer: {} as any, stateMachine: {} as any, browser: {} as any, terminal: {} as any,
    },
    controllerEvents, viewportEvents, get switched() { return switched; },
  };
}

describe('narrative tools', () => {
  it('narrate dispatches a viewport caption', async () => {
    const h = makeCtx();
    const reg = new ToolRegistry();
    for (const t of narrateTools(h.ctx as any)) reg.register(t);
    await reg.invoke('narrate', { text: 'hello' });
    expect(h.viewportEvents[0][1]).toMatchObject({ text: 'hello', verbatim: false });
  });

  it('narrate_verbatim sets verbatim flag true', async () => {
    const h = makeCtx();
    const reg = new ToolRegistry();
    for (const t of narrateTools(h.ctx as any)) reg.register(t);
    await reg.invoke('narrate_verbatim', { text: 'verbatim line' });
    expect(h.viewportEvents[0][1]).toMatchObject({ verbatim: true });
  });

  it('chat_post sends agent text to controller', async () => {
    const h = makeCtx();
    const reg = new ToolRegistry();
    reg.register(chatPostTool(h.ctx as any));
    await reg.invoke('chat_post', { text: 'hi from agent' });
    expect(h.controllerEvents[0][1]).toMatchObject({ text: 'hi from agent' });
  });

  it('switch_surface flips the surface', async () => {
    const h = makeCtx();
    const reg = new ToolRegistry();
    reg.register(surfaceTool(h.ctx as any));
    await reg.invoke('switch_surface', { surface: 'browser' });
    expect(h.switched).toBe('browser');
  });
});
```

- [ ] **Step 9: Run tests to verify they pass**

Run: `pnpm test tests/mcp-tools-narrative.test.ts`
Expected: 4 tests pass.

- [ ] **Step 10: Commit**

```bash
git add src/main/mcp/context.ts src/main/mcp/tools/ tests/mcp-tools-narrative.test.ts
git commit -m "feat(mcp/tools): narrate, narrate_verbatim, pause, switch_surface, chat_post, step_marker, end_demo"
```

---

### Task 16: MCP tools — terminal_run, terminal_type, terminal_send_keys

**Files:**
- Create: `src/main/mcp/tools/terminal.ts`

- [ ] **Step 1: Write `src/main/mcp/tools/terminal.ts`**

```ts
import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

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
        const result = await ctx.performer.terminalType(command, true);
        if (result.aborted) return { ok: false, aborted: true };
        if (wait_for_pattern) {
          await waitForPty(ctx, new RegExp(wait_for_pattern), timeout_ms);
        }
        ctx.sendToController(ctx.CHANNELS.SystemEvent, { text: `terminal_run(${command})`, level: 'tool' });
        return { ok: true };
      },
    },
    {
      name: 'terminal_type',
      description: 'Type text into the active terminal (char-by-char). `with_enter: true` appends a carriage return.',
      inputSchema: z.object({ text: z.string(), with_enter: z.boolean().default(false) }),
      handler: async ({ text, with_enter }) => {
        const r = await ctx.performer.terminalType(text, with_enter);
        return { ok: !r.aborted, aborted: r.aborted };
      },
    },
    {
      name: 'terminal_send_keys',
      description: 'Send raw key sequences to the terminal (e.g. "\\u0003" for Ctrl-C).',
      inputSchema: z.object({ keys: z.string().min(1) }),
      handler: async ({ keys }) => {
        ctx.terminal.write(keys);
        return { ok: true };
      },
    },
  ];
}

async function waitForPty(ctx: ToolContext, pattern: RegExp, timeoutMs: number): Promise<void> {
  // The terminal controller only forwards onData via main → viewport (Task 8).
  // For wait-for-pattern we tap into the pty directly by exposing a buffered listener
  // (see Task 17 wiring). If not available, fall back to time-based wait.
  const buf: string[] = [];
  const off = (ctx.terminal as any).addSink?.((chunk: string) => buf.push(chunk));
  const start = Date.now();
  try {
    while (true) {
      if (pattern.test(buf.join(''))) return;
      if (Date.now() - start > timeoutMs) throw new Error('terminal_run: wait_for_pattern timed out');
      await ctx.sleep(60);
    }
  } finally {
    off?.();
  }
}
```

- [ ] **Step 2: Add the `addSink` extension to `TerminalController`**

Modify `src/main/surfaces/terminal.ts` — add a sinks array and helper:

```ts
// (replace the class with this extended version)
export class TerminalController {
  private pty: IPty | null = null;
  private sinks = new Set<(chunk: string) => void>();

  start(opts: TerminalControllerOptions): void {
    if (this.pty) return;
    const shell = opts.shell ?? process.env['SHELL'] ?? '/bin/zsh';
    this.pty = spawn(shell, [], {
      name: 'xterm-color',
      cols: opts.cols ?? 100,
      rows: opts.rows ?? 30,
      cwd: opts.cwd ?? process.env['HOME'],
      env: process.env as Record<string, string>,
    });
    this.pty.onData(chunk => {
      opts.onData(chunk);
      for (const sink of this.sinks) sink(chunk);
    });
    if (opts.onExit) this.pty.onExit(({ exitCode }) => opts.onExit!(exitCode));
  }

  addSink(fn: (chunk: string) => void): () => void {
    this.sinks.add(fn);
    return () => this.sinks.delete(fn);
  }

  write(chunk: string): void { this.pty?.write(chunk); }
  resize(cols: number, rows: number): void { this.pty?.resize(cols, rows); }
  kill(): void { this.pty?.kill(); this.pty = null; }
}
```

- [ ] **Step 3: Typecheck**

Run: `pnpm typecheck`
Expected: passes.

- [ ] **Step 4: Commit**

```bash
git add src/main/mcp/tools/terminal.ts src/main/surfaces/terminal.ts
git commit -m "feat(mcp/tools): terminal_run, terminal_type, terminal_send_keys (with pty sinks)"
```

---

### Task 17: MCP tools — browser_goto, browser_click, browser_type, browser_wait, browser_screenshot, browser_eval

**Files:**
- Create: `src/main/mcp/tools/browser.ts`

- [ ] **Step 1: Write `src/main/mcp/tools/browser.ts`**

```ts
import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

export function browserTools(ctx: ToolContext): ToolDefinition[] {
  return [
    {
      name: 'browser_goto',
      description: 'Navigate the embedded browser to a URL.',
      inputSchema: z.object({ url: z.string().url() }),
      handler: async ({ url }) => {
        await ctx.browser.goto(url);
        await ctx.browser.injectCursorOverlay();
        ctx.sendToController(ctx.CHANNELS.SystemEvent, { text: `browser_goto(${url})`, level: 'tool' });
        return { ok: true };
      },
    },
    {
      name: 'browser_click',
      description: 'Click an element by CSS selector or visible text. Cursor tweens to the target first.',
      inputSchema: z.union([
        z.object({ selector: z.string().min(1) }),
        z.object({ text: z.string().min(1) }),
      ]),
      handler: async input => {
        await ctx.performer.browserClick(input);
        ctx.sendToController(ctx.CHANNELS.SystemEvent, { text: `browser_click(${'selector' in input ? input.selector : input.text})`, level: 'tool' });
        return { ok: true };
      },
    },
    {
      name: 'browser_type',
      description: 'Focus an input by CSS selector and type text character-by-character.',
      inputSchema: z.object({ selector: z.string().min(1), text: z.string() }),
      handler: async ({ selector, text }) => {
        const r = await ctx.performer.browserType(selector, text);
        ctx.sendToController(ctx.CHANNELS.SystemEvent, { text: `browser_type(${selector}, …${text.length} chars)`, level: 'tool' });
        return { ok: !r.aborted, aborted: r.aborted };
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
        await ctx.browser.waitFor({ selector, text }, timeout_ms);
        return { ok: true };
      },
    },
    {
      name: 'browser_screenshot',
      description: 'Capture the current viewport as a PNG (returns base64-encoded).',
      inputSchema: z.object({}),
      handler: async () => {
        const buf = await ctx.browser.screenshot();
        return { ok: true, png_base64: buf.toString('base64') };
      },
    },
    {
      name: 'browser_eval',
      description: 'Evaluate a JavaScript expression in the page and return the result.',
      inputSchema: z.object({ js: z.string().min(1) }),
      handler: async ({ js }) => {
        const value = await (ctx.browser as any).view.webContents.executeJavaScript(js, true);
        return { ok: true, value };
      },
    },
  ];
}
```

- [ ] **Step 2: Add a thin accessor for the webContents from BrowserController**

Modify `src/main/surfaces/browser.ts` — at the bottom of the class add:

```ts
  // Escape hatch for tools that need direct JS evaluation.
  getWebContents() {
    return this.view?.webContents ?? null;
  }
```

Then update `browser.ts` tool `browser_eval` to use it:

```ts
      handler: async ({ js }) => {
        const wc = ctx.browser.getWebContents();
        if (!wc) throw new Error('Browser surface not attached');
        const value = await wc.executeJavaScript(js, true);
        return { ok: true, value };
      },
```

- [ ] **Step 3: Typecheck**

Run: `pnpm typecheck`
Expected: passes.

- [ ] **Step 4: Commit**

```bash
git add src/main/mcp/tools/browser.ts src/main/surfaces/browser.ts
git commit -m "feat(mcp/tools): browser_goto, browser_click, browser_type, browser_wait, browser_screenshot, browser_eval"
```

---

## Phase G — Agent CLI Integration (Tasks 18-20)

### Task 18: CLI subprocess wrapper (claude / cursor-agent in stream-json mode)

**Files:**
- Create: `src/main/agent/cli.ts`
- Create: `tests/agent-cli.test.ts`

- [ ] **Step 1: Write the failing test**

Create `tests/agent-cli.test.ts` (tests the parser only — process spawn is integration-tested manually):

```ts
import { describe, it, expect } from 'vitest';
import { parseStreamJsonLine } from '../src/main/agent/cli';

describe('parseStreamJsonLine', () => {
  it('parses an assistant text event', () => {
    const e = parseStreamJsonLine('{"type":"assistant","text":"hello"}');
    expect(e).toEqual({ type: 'assistant', text: 'hello' });
  });

  it('parses a tool_use event', () => {
    const e = parseStreamJsonLine('{"type":"tool_use","name":"narrate","input":{"text":"hi"}}');
    expect(e).toEqual({ type: 'tool_use', name: 'narrate', input: { text: 'hi' } });
  });

  it('returns null for non-json garbage', () => {
    expect(parseStreamJsonLine('not json')).toBeNull();
  });

  it('returns null for json without a type', () => {
    expect(parseStreamJsonLine('{"foo":"bar"}')).toBeNull();
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `pnpm test tests/agent-cli.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write `src/main/agent/cli.ts`**

```ts
import { spawn, ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';

export type StreamEvent =
  | { type: 'assistant'; text: string }
  | { type: 'tool_use'; name: string; input: unknown }
  | { type: 'result'; tool_use_id?: string; content: unknown }
  | { type: 'system'; message: string };

export function parseStreamJsonLine(line: string): StreamEvent | null {
  let obj: any;
  try {
    obj = JSON.parse(line);
  } catch {
    return null;
  }
  if (!obj || typeof obj.type !== 'string') return null;
  if (obj.type === 'assistant' && typeof obj.text === 'string') return { type: 'assistant', text: obj.text };
  if (obj.type === 'tool_use' && typeof obj.name === 'string') return { type: 'tool_use', name: obj.name, input: obj.input };
  if (obj.type === 'result') return { type: 'result', tool_use_id: obj.tool_use_id, content: obj.content };
  if (obj.type === 'system') return { type: 'system', message: String(obj.message ?? '') };
  return null;
}

export interface CliOptions {
  provider: 'claude' | 'cursor';
  cwd: string;
  mcpServerCommand: string[]; // e.g. ["node", "out/main/mcp-stdio-runner.js"]
  onEvent: (e: StreamEvent) => void;
  onExit: (code: number | null) => void;
}

export class AgentCli {
  private proc: ChildProcessWithoutNullStreams | null = null;

  start(opts: CliOptions): void {
    const args = opts.provider === 'claude'
      ? ['-p', '--output-format', 'stream-json', '--input-format', 'stream-json', '--mcp-server', opts.mcpServerCommand.join(' ')]
      : ['agent', '--stream-json', '--mcp', opts.mcpServerCommand.join(' ')];
    const cmd = opts.provider === 'claude' ? 'claude' : 'cursor-agent';
    this.proc = spawn(cmd, args, { cwd: opts.cwd, stdio: ['pipe', 'pipe', 'pipe'] });

    const rl = createInterface({ input: this.proc.stdout });
    rl.on('line', line => {
      const evt = parseStreamJsonLine(line);
      if (evt) opts.onEvent(evt);
    });
    this.proc.stderr.on('data', chunk => opts.onEvent({ type: 'system', message: chunk.toString() }));
    this.proc.on('exit', code => opts.onExit(code));
  }

  send(text: string): void {
    if (!this.proc) return;
    this.proc.stdin.write(JSON.stringify({ type: 'user', text }) + '\n');
  }

  stop(): void {
    this.proc?.kill('SIGINT');
    this.proc = null;
  }
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `pnpm test tests/agent-cli.test.ts`
Expected: 4 tests pass.

- [ ] **Step 5: Commit**

```bash
git add src/main/agent/cli.ts tests/agent-cli.test.ts
git commit -m "feat(agent): CLI subprocess wrapper with stream-json line parser"
```

---

### Task 19: Agent session — write session dir, generate preamble, glue to MCP

**Files:**
- Create: `src/main/agent/prompts.ts`
- Create: `src/main/agent/session.ts`
- Create: `src/main/mcp-stdio-runner.ts` (entry for the MCP subprocess)
- Modify: `electron.vite.config.ts` (add the runner as a second main entry)
- Create: `tests/agent-session.test.ts`

- [ ] **Step 1: Write `src/main/agent/prompts.ts`**

```ts
import type { ParsedRunbook } from '../runbook/types';

export function renderPreamble(runbook: ParsedRunbook): string {
  const totalSayBlocks = runbook.steps.reduce((acc, s) => acc + s.blocks.filter(b => b.kind === 'say').length, 0);
  return `# agent_humanoide preamble

You are the "performer" of a live screen-shared demo. The human presenter
will talk over the demo; you drive the surfaces and narrate.

## Your tools (MCP)

You have ONLY these tools. Do not use bash, file edits, or web fetches.

- narrate(text)            — free-form narration on the viewport.
- narrate_verbatim(text)   — verbatim narration. Use ONLY for \`say\` blocks.
- pause(ms)                — dramatic pause.
- switch_surface(surface)  — 'terminal' | 'browser'.
- browser_goto(url) / browser_click({selector|text}) / browser_type(selector,text)
- browser_wait({selector|text}, timeout_ms) / browser_screenshot() / browser_eval(js)
- terminal_run(command, wait_for_pattern?) / terminal_type(text, with_enter) / terminal_send_keys(keys)
- chat_post(text)          — message in the Controller chat panel (not the viewport).
- step_marker(index, total)— emit at the START of each step so the UI advances.
- end_demo(summary)        — finish.

## Hard rules

1. Execute every \`say\` block VERBATIM, in order, via narrate_verbatim. There are ${totalSayBlocks} say blocks in this runbook. Never paraphrase a \`say\` block.
2. Default to human pacing. The Performer enforces character-by-character timing — you do not insert manual delays except via pause().
3. Between actions, watch the chat. If the user says "pause" or "stop", halt and acknowledge via chat_post; do not continue calling action tools.
4. On step failure (selector not found, command non-zero exit): narrate the obstacle once via narrate(), try one fallback if obvious, then chat_post for guidance — never silently retry forever.
5. Emit step_marker at the START of every step.
6. When the runbook is complete, call end_demo with a one-sentence summary.

## Runbook

Read \`runbook.md\` (auto-loaded in your context via this file) and run it.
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

- [ ] **Step 2: Write the failing test**

Create `tests/agent-session.test.ts`:

```ts
import { describe, it, expect } from 'vitest';
import { parseRunbook } from '../src/main/runbook/parser';
import { renderPreamble, renderResolvedRunbook } from '../src/main/agent/prompts';

const SAMPLE = `---
id: x
title: T
surface: browser
variables:
  who: "World"
---

## Step 1 — Hi
Say hello.

\`\`\`say
Hi {{who}}.
\`\`\`
`;

describe('prompt rendering', () => {
  it('renders preamble counting say blocks', () => {
    const r = parseRunbook(SAMPLE);
    const p = renderPreamble(r);
    expect(p).toContain('1 say blocks');
  });

  it('renders resolved runbook with substituted variables', () => {
    const r = parseRunbook(SAMPLE);
    const out = renderResolvedRunbook(r);
    expect(out).toContain('Hi World.');
    expect(out).toContain('## Step 1 — Hi');
  });
});
```

- [ ] **Step 3: Write `src/main/agent/session.ts`**

```ts
import { mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ParsedRunbook } from '../runbook/types';
import { renderPreamble, renderResolvedRunbook } from './prompts';

export interface SessionPaths {
  dir: string;
  preamblePath: string;
  runbookPath: string;
}

export async function writeSession(rootDir: string, runbook: ParsedRunbook, provider: 'claude' | 'cursor'): Promise<SessionPaths> {
  const dir = join(rootDir, '.demo-session');
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const preamble = renderPreamble(runbook);
  const resolved = renderResolvedRunbook(runbook);
  const preambleName = provider === 'claude' ? 'CLAUDE.md' : 'AGENTS.md';
  const preamblePath = join(dir, preambleName);
  const runbookPath = join(dir, 'runbook.md');
  await writeFile(preamblePath, preamble, 'utf8');
  await writeFile(runbookPath, resolved, 'utf8');
  return { dir, preamblePath, runbookPath };
}
```

- [ ] **Step 4: Write `src/main/mcp-stdio-runner.ts`**

This is the binary the CLI spawns as its MCP server. It is launched from the Electron app via IPC — but the CLI talks to it over stdio. The runner imports the registry built by the Electron main process **through a shared file-descriptor IPC channel**: simplest viable form for the POC is to host the MCP server inside the Electron main process and accept connections over a Unix socket. To keep the POC simple, this runner is a **thin proxy** that forwards JSON-RPC to/from the main process via a Unix socket.

```ts
import net from 'node:net';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const SOCKET = process.env['HUMANOIDE_MCP_SOCKET'];
if (!SOCKET) {
  console.error('HUMANOIDE_MCP_SOCKET env var not set');
  process.exit(1);
}

const socket = net.createConnection(SOCKET);
function rpc<T>(method: string, params: any): Promise<T> {
  return new Promise((resolve, reject) => {
    const id = Math.random().toString(36).slice(2);
    const onData = (buf: Buffer) => {
      for (const line of buf.toString('utf8').split('\n').filter(Boolean)) {
        try {
          const msg = JSON.parse(line);
          if (msg.id === id) {
            socket.off('data', onData);
            msg.error ? reject(new Error(msg.error)) : resolve(msg.result);
          }
        } catch {}
      }
    };
    socket.on('data', onData);
    socket.write(JSON.stringify({ id, method, params }) + '\n');
  });
}

const server = new Server({ name: 'agent-humanoide', version: '0.1.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => rpc('tools/list', {}));
server.setRequestHandler(CallToolRequestSchema, async req => {
  const result = await rpc<any>('tools/call', { name: req.params.name, arguments: req.params.arguments });
  return { content: [{ type: 'text', text: JSON.stringify(result) }] };
});

await server.connect(new StdioServerTransport());
```

- [ ] **Step 5: Modify `electron.vite.config.ts` — add mcp-stdio-runner as a second main entry**

Replace the `main:` section with:

```ts
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve('src/main/index.ts'),
          'mcp-stdio-runner': resolve('src/main/mcp-stdio-runner.ts'),
        },
      },
    },
  },
```

- [ ] **Step 6: Run prompt tests**

Run: `pnpm test tests/agent-session.test.ts`
Expected: 2 tests pass.

- [ ] **Step 7: Commit**

```bash
git add src/main/agent/ src/main/mcp-stdio-runner.ts electron.vite.config.ts tests/agent-session.test.ts
git commit -m "feat(agent): session dir + preamble + mcp-stdio-runner proxy"
```

---

### Task 20: End-to-end wiring — Start button spawns CLI, MCP socket bridges, chat steers

**Files:**
- Modify: `src/main/index.ts`

This task glues every prior piece into a working run. There's a lot to wire; do it in tight, verifiable substeps.

- [ ] **Step 1: Add the Unix socket MCP bridge**

Replace the entire `src/main/index.ts` with:

```ts
import { app, BrowserWindow, ipcMain } from 'electron';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { CHANNELS } from '../shared/ipc-contracts';
import { TerminalController } from './surfaces/terminal';
import { BrowserController } from './surfaces/browser';
import { DemoStateMachine } from './performer/state';
import { Performer } from './performer/performer';
import { ToolRegistry } from './mcp/registry';
import { narrateTools } from './mcp/tools/narrate';
import { pauseTool } from './mcp/tools/pause';
import { surfaceTool } from './mcp/tools/surface';
import { chatPostTool } from './mcp/tools/chat-post';
import { stepMarkerTool } from './mcp/tools/step-marker';
import { endDemoTool } from './mcp/tools/end-demo';
import { terminalTools } from './mcp/tools/terminal';
import { browserTools } from './mcp/tools/browser';
import { listRunbooks, loadRunbookById } from './runbook/loader';
import { parseRunbook } from './runbook/parser';
import { writeSession } from './agent/session';
import { AgentCli } from './agent/cli';
import { sleep } from './performer/pacing';

const __dirname = dirname(fileURLToPath(import.meta.url));

let controllerWin: BrowserWindow | null = null;
let viewportWin: BrowserWindow | null = null;
let mcpSocketServer: net.Server | null = null;

function loadRenderer(win: BrowserWindow, name: 'controller' | 'viewport') {
  const devUrl = process.env['ELECTRON_RENDERER_URL'];
  if (devUrl) win.loadURL(`${devUrl}/src/renderer/${name}/index.html`);
  else win.loadFile(resolve(__dirname, `../renderer/${name}/index.html`));
}

function sendToController<T>(channel: string, payload: T) { controllerWin?.webContents.send(channel, payload); }
function sendToViewport<T>(channel: string, payload: T) { viewportWin?.webContents.send(channel, payload); }

function createControllerWindow() {
  controllerWin = new BrowserWindow({
    width: 900, height: 700, title: 'agent_humanoide — Controller', backgroundColor: '#0f1115',
    webPreferences: { preload: resolve(__dirname, '../preload/controller.js'), contextIsolation: true, sandbox: false },
  });
  loadRenderer(controllerWin, 'controller');
}

function createViewportWindow() {
  viewportWin = new BrowserWindow({
    width: 1280, height: 720, title: 'agent_humanoide — Viewport', backgroundColor: '#0a0a0a',
    webPreferences: { preload: resolve(__dirname, '../preload/viewport.js'), contextIsolation: true, sandbox: false },
  });
  loadRenderer(viewportWin, 'viewport');
}

const runbooksDir = process.env['RUNBOOKS_DIR']
  ? resolve(process.cwd(), process.env['RUNBOOKS_DIR'])
  : resolve(process.cwd(), 'runbooks');
const provider = (process.env['LLM_PROVIDER'] === 'cursor' ? 'cursor' : 'claude') as 'claude' | 'cursor';

const terminal = new TerminalController();
const browser = new BrowserController();
const stateMachine = new DemoStateMachine();
let performer: Performer;
let currentSurface: 'terminal' | 'browser' = 'terminal';
function switchSurface(s: 'terminal' | 'browser') {
  currentSurface = s;
  browser.setVisible(s === 'browser');
  sendToViewport(CHANNELS.SurfaceSwitch, { surface: s });
}

const registry = new ToolRegistry();
const cli = new AgentCli();
let activeRunbookId: string | null = null;

stateMachine.subscribe(snap => sendToController(CHANNELS.StateUpdate, snap));

function buildToolContext() {
  return {
    performer, stateMachine, browser, terminal,
    sendToController, sendToViewport, switchSurface,
    CHANNELS, sleep,
  };
}

function registerAllTools() {
  const ctx = buildToolContext();
  for (const t of narrateTools(ctx as any)) registry.register(t);
  registry.register(pauseTool(ctx as any));
  registry.register(surfaceTool(ctx as any));
  registry.register(chatPostTool(ctx as any));
  registry.register(stepMarkerTool(ctx as any));
  registry.register(endDemoTool(ctx as any));
  for (const t of terminalTools(ctx as any)) registry.register(t);
  for (const t of browserTools(ctx as any)) registry.register(t);
}

function startMcpSocketServer(socketPath: string) {
  mcpSocketServer = net.createServer(socket => {
    let buf = '';
    socket.on('data', async chunk => {
      buf += chunk.toString('utf8');
      let idx: number;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let msg: any;
        try { msg = JSON.parse(line); } catch { continue; }
        try {
          if (msg.method === 'tools/list') {
            const result = { tools: registry.list().map(t => ({ name: t.name, description: t.description })) };
            socket.write(JSON.stringify({ id: msg.id, result }) + '\n');
          } else if (msg.method === 'tools/call') {
            const result = await registry.invoke(msg.params.name, msg.params.arguments);
            socket.write(JSON.stringify({ id: msg.id, result }) + '\n');
          } else {
            socket.write(JSON.stringify({ id: msg.id, error: `Unknown method: ${msg.method}` }) + '\n');
          }
        } catch (err) {
          socket.write(JSON.stringify({ id: msg.id, error: String(err) }) + '\n');
        }
      }
    });
  });
  return new Promise<void>(r => mcpSocketServer!.listen(socketPath, () => r()));
}

app.whenReady().then(async () => {
  createControllerWindow();
  createViewportWindow();

  terminal.start({ onData: chunk => sendToViewport(CHANNELS.TerminalData, { chunk }) });
  browser.attach(viewportWin!);
  browser.setVisible(false);

  performer = new Performer({ browser: browser as any, terminal: terminal as any });
  registerAllTools();

  const socketPath = join(tmpdir(), `humanoide-mcp-${process.pid}.sock`);
  await startMcpSocketServer(socketPath);

  ipcMain.on(CHANNELS.TerminalInput, (_e, p: { chunk: string }) => terminal.write(p.chunk));
  ipcMain.handle(CHANNELS.ListRunbooks, async () => listRunbooks(runbooksDir));

  ipcMain.handle(CHANNELS.TransportStart, async () => {
    if (stateMachine.status !== 'idle' && stateMachine.status !== 'stopped' && stateMachine.status !== 'done' && stateMachine.status !== 'errored') return;
    const list = await listRunbooks(runbooksDir);
    const id = activeRunbookId ?? list[0]?.id;
    if (!id) {
      sendToController(CHANNELS.SystemEvent, { text: 'No runbooks found in ' + runbooksDir, level: 'error' });
      return;
    }
    stateMachine.dispatch({ type: 'start' });
    try {
      const { raw } = await loadRunbookById(runbooksDir, id);
      const parsed = parseRunbook(raw);
      const session = await writeSession(process.cwd(), parsed, provider);
      switchSurface(parsed.frontmatter.surface);
      if (parsed.frontmatter.surface === 'browser' && parsed.frontmatter.start_url) {
        await browser.goto(parsed.frontmatter.start_url);
        await browser.injectCursorOverlay();
      } else if (parsed.frontmatter.surface === 'terminal' && parsed.frontmatter.start_command) {
        terminal.write(parsed.frontmatter.start_command + '\r');
      }
      process.env['HUMANOIDE_MCP_SOCKET'] = socketPath;
      cli.start({
        provider,
        cwd: session.dir,
        mcpServerCommand: ['node', resolve(__dirname, 'mcp-stdio-runner.js')],
        onEvent: e => {
          if (e.type === 'assistant') sendToController(CHANNELS.ChatAgentText, { text: e.text });
          else if (e.type === 'system') sendToController(CHANNELS.SystemEvent, { text: e.message, level: 'tool' });
        },
        onExit: code => {
          sendToController(CHANNELS.SystemEvent, { text: `CLI exited (${code})`, level: 'state' });
          if (stateMachine.status === 'running' || stateMachine.status === 'paused') stateMachine.dispatch({ type: 'end' });
        },
      });
      stateMachine.dispatch({ type: 'ready' });
      cli.send('Begin the demo following runbook.md.');
    } catch (err) {
      stateMachine.dispatch({ type: 'error', message: String(err) });
      sendToController(CHANNELS.SystemEvent, { text: String(err), level: 'error' });
    }
  });

  ipcMain.handle(CHANNELS.TransportPause, async () => {
    performer.pause();
    stateMachine.dispatch({ type: 'pause' });
    cli.send('Pause requested. Acknowledge in chat and wait for further instructions.');
  });

  ipcMain.handle(CHANNELS.TransportResume, async () => {
    performer.resume();
    stateMachine.dispatch({ type: 'resume' });
    cli.send('Resume.');
  });

  ipcMain.handle(CHANNELS.TransportStop, async () => {
    cli.stop();
    performer.pause();
    stateMachine.dispatch({ type: 'stop' });
  });

  ipcMain.handle(CHANNELS.ChatSend, async (_e, p: { text: string }) => {
    cli.send(p.text);
  });

  controllerWin!.webContents.once('did-finish-load', () => switchSurface('terminal'));

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createControllerWindow();
      createViewportWindow();
    }
  });
});

app.on('window-all-closed', () => {
  cli.stop();
  mcpSocketServer?.close();
  if (process.platform !== 'darwin') app.quit();
});
```

- [ ] **Step 2: Typecheck**

Run: `pnpm typecheck`
Expected: passes.

- [ ] **Step 3: Manual end-to-end smoke**

Run: `pnpm dev`
Expected:
- Two windows open.
- Controller shows "Smoketest runbook" in the picker.
- Click Start → state goes idle → starting → running.
- Controller chat log shows `▸ ...` events as the agent calls tools. Within ~5–15s an assistant text reply or a `narrate(...)` event should appear if `claude` is installed and authenticated.
- If `claude` is not installed, you'll see "CLI exited (...)" in the event log. That's expected; install it and re-run.

- [ ] **Step 4: Commit**

```bash
git add src/main/index.ts
git commit -m "feat(integration): start → spawn CLI, MCP socket bridge, chat → cli stdin"
```

---

## Phase H — Example + Polish (Tasks 21-22)

### Task 21: A real worked example runbook

**Files:**
- Create: `runbooks/example-auth-flow.md`
- Delete: `runbooks/_smoketest.md`

- [ ] **Step 1: Write `runbooks/example-auth-flow.md`**

```markdown
---
id: example-auth-flow
title: Example — Wikipedia signup walkthrough
surface: browser
start_url: https://en.wikipedia.org/wiki/Special:CreateAccount
variables:
  username: "demo_user_2026"
duration: "~30s"
---

## Step 1 — Land on the signup page
Call step_marker for this step. Pause briefly so the audience can see the page.

​```say
Today I'll walk through what the Wikipedia account signup looks like, just as a quick example of agent_humanoide driving a real browser.
​```

## Step 2 — Fill the username
Find the username input (selector `input#wpName2`) and type the value `{{username}}` into it, slowly.

​```say
Watch how the input fills out character by character — that's the human-pacing tool layer at work.
​```

## Step 3 — Wrap up
Don't actually submit anything. Just narrate the wrap-up.

​```say
That's the full demo. Two windows: this one for the audience, and the controller on my other screen for steering. End of demo.
​```

Call end_demo with a one-sentence summary.
```

- [ ] **Step 2: Delete the smoketest**

```bash
rm runbooks/_smoketest.md
```

- [ ] **Step 3: Manual verify**

Run: `pnpm dev`
Expected:
- Controller dropdown shows "Example — Wikipedia signup walkthrough"
- Click Start. Viewport switches to browser, navigates to the Wikipedia signup page.
- Agent narrates the intro `say` block verbatim.
- Cursor tweens to the username field, types the username slowly.
- Wrap-up narration appears.
- State pill ends in "done".

- [ ] **Step 4: Commit**

```bash
git add runbooks/
git commit -m "feat(runbook): example auth-flow walkthrough on Wikipedia signup"
```

---

### Task 22: README, .env.example finalize, dev-script docs

**Files:**
- Create: `README.md`

- [ ] **Step 1: Write `README.md`**

```markdown
# agent_humanoide

POC Mac app for live, LLM-driven screen-share demos. A presenter writes Markdown runbooks; the app spawns Claude Code or Cursor CLI with an embedded MCP server to drive an embedded terminal or browser surface with human-paced actions and on-screen narration.

See `docs/superpowers/specs/2026-05-11-agent-humanoide-design.md` for the design.

## Requirements

- macOS (tested), Node 20+, pnpm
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
- **Controller** — chat panel, transport buttons, event log. Put on your second monitor.
- **Viewport** — full-bleed terminal or browser surface, with a narration caption. Share this in Zoom/Meet.

## Writing runbooks

Drop `.md` files into `./runbooks/` (or wherever `RUNBOOKS_DIR` points). Each runbook:

- has YAML frontmatter with `id`, `title`, `surface` (`terminal` or `browser`), and optionally `start_url`, `start_command`, `variables`.
- has body sections introduced by `## Step N — title`.
- can include verbatim narration in fenced code blocks tagged `say` — the agent will speak these exactly.

See `runbooks/example-auth-flow.md` for a working example.

## Tests

```bash
pnpm test
```

## Scope

This is a POC. Out of scope for now: voice (TTS/STT), single-window fallback, recording/replay, native Mac app control, code-signing.
```

- [ ] **Step 2: Verify .env.example is in good shape (already created in Task 1)**

It already contains `LLM_PROVIDER` and `RUNBOOKS_DIR`. No change needed.

- [ ] **Step 3: Final typecheck + test sweep**

```bash
pnpm typecheck
pnpm test
```

Expected: typecheck passes; all tests pass.

- [ ] **Step 4: Commit**

```bash
git add README.md
git commit -m "docs: README with setup, dev, and runbook authoring"
```

---

## Self-Review Notes

After writing this plan, the author checked it against the spec:

1. **Spec coverage** — each numbered section is mapped:
   - §1 Goal & Audience → Task 22 README + overall scope
   - §2 User Flow → Tasks 12–13 (top bar + transport) and Task 20 (start flow)
   - §3 Two-window layout → Tasks 6–7 + Task 12 (top bar) + Task 11 (chat) + Task 9 (browser) + Task 8 (terminal)
   - §4 Runbook format → Task 3 (parser)
   - §5.1 Architecture → Task 20 (integration)
   - §5.2 CLI integration → Task 18 + Task 20
   - §5.3 Tool catalog → Tasks 15, 16, 17 (every tool listed)
   - §5.4 Session directory → Task 19
   - §5.5 Preamble rules → Task 19 `prompts.ts`
   - §5.6 Pacing → Task 5 + Task 10 (Performer)
   - §5.7 Cancellation → Task 5 (AbortedError) + Task 10 (Performer.pause)
   - §6 State model → Task 4 (state machine) + Task 13 (wiring)
   - §7 Project structure → matches exactly across Tasks 1–22
   - §8 Dependencies → Task 1 package.json
   - §9.1/9.2 Scope → Task 22 README

2. **Placeholder scan** — no TBDs, no "implement later", every step has actual code.

3. **Type consistency** — `Performer`, `BrowserController`, `TerminalController`, `ToolRegistry`, `ParsedRunbook`, `DemoStatus`, `CHANNELS.*` all defined once and reused with the same names.

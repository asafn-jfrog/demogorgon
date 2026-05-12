# Long-Lived TTS Worker Engine — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace per-utterance `SubprocessTtsEngine` with `WorkerTtsEngine`, a persistent worker that loads the sherpa-onnx VITS model once and accepts JSON-line synth/abort/quit commands over stdio for the remaining lifetime of the Electron app.

**Architecture:** New `src/main/tts/worker-engine.ts` adapter implements the existing `TtsEngine` port; lazy-spawns `scripts/tts-worker.mjs` via vanilla Node; uses readline on the worker's stdout for line framing; tracks a single `inflight` promise per active synth; on unexpected exit clears its handle so the next `synthesize()` respawns. `TtsService` gains a `dispose()` that delegates to `engine.dispose?.()`. `app.on('before-quit')` in `src/main/index.ts` calls it. Spec: `docs/superpowers/specs/2026-05-12-tts-worker-engine-design.md`.

**Tech Stack:** TypeScript (strict), Node 22 ESM, vitest, Electron, sherpa-onnx-node (in worker only), readline + PassThrough from `node:stream` (tests).

---

## File Structure

**Create:**

- `src/main/tts/node-bin.ts` — shared `findNodeBin()` util, lifted out of `subprocess-engine.ts` so both engines can use it.
- `src/main/tts/worker-engine.ts` — new long-lived worker adapter implementing the `TtsEngine` port.
- `src/main/tts/worker-engine.test.ts` — 11 unit tests; injects `spawnFn`; uses `PassThrough` for fake stdout/stderr and `vi.fn()` for fake stdin writes.
- `scripts/tts-worker.mjs` — persistent worker script: boot → READY → readline dispatch loop → synth/abort/quit handlers → shutdown safety nets.

**Modify:**

- `src/main/tts/engine.ts` — add optional `dispose?(): Promise<void>` to the `TtsEngine` interface.
- `src/main/tts/service.ts` — add `async dispose(): Promise<void>` that calls `stop()` then `engine.dispose?.()`. Idempotent.
- `src/main/tts/service.test.ts` — one new test for `service.dispose()` delegation.
- `src/main/tts/subprocess-engine.ts` — replace inline `findNodeBin` with import from `./node-bin`.
- `src/main/tts/index.ts` — factory builds `WorkerTtsEngine` instead of `SubprocessTtsEngine`; export `WorkerTtsEngine`.
- `src/main/index.ts` — `resolveScriptPath()` returns `scripts/tts-worker.mjs` (dev) / packaged equivalent; add `app.on('before-quit')` hook that calls `tts.dispose()`.
- `README.md` — append a standalone worker CLI smoke (replaces the per-utterance one).

**Unchanged:**

- `scripts/tts-speak.mjs` — kept for diagnostic use of `SubprocessTtsEngine`. No longer the production path.
- `src/main/tts/sherpa-engine.ts`, `src/main/tts/fake-engine.ts`, `src/main/tts/subprocess-engine.test.ts`, `src/main/tts/sherpa-engine.test.ts`, all non-tts files in `src/main/`, all renderer files, all existing tests under `tests/`.

---

### Task 1: Extend `TtsEngine` port + `TtsService.dispose()`

**Files:**
- Modify: `src/main/tts/engine.ts`
- Modify: `src/main/tts/service.ts`
- Test: `src/main/tts/service.test.ts`

- [ ] **Step 1: Write the failing tests**

Append to `src/main/tts/service.test.ts` (inside the existing top-level `describe` or as a new `describe('TtsService — dispose')` block):

```ts
describe('TtsService — dispose', () => {
  it('calls engine.dispose() when the engine implements it', async () => {
    const dispose = vi.fn().mockResolvedValue(undefined);
    const engine = new FakeTtsEngine({ delayMs: 0 });
    (engine as unknown as { dispose: () => Promise<void> }).dispose = dispose;
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    await svc.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('is a no-op when the engine does not implement dispose', async () => {
    const engine = new FakeTtsEngine({ delayMs: 0 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    await expect(svc.dispose()).resolves.toBeUndefined();
  });

  it('is idempotent — second call does not re-invoke engine.dispose', async () => {
    const dispose = vi.fn().mockResolvedValue(undefined);
    const engine = new FakeTtsEngine({ delayMs: 0 });
    (engine as unknown as { dispose: () => Promise<void> }).dispose = dispose;
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    await svc.dispose();
    await svc.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});
```

The first line of `service.test.ts` already imports `vi` if I am wrong about that, add `vi` to the existing `vitest` import:

```ts
import { describe, it, expect, vi } from 'vitest';
```

- [ ] **Step 2: Run the tests to verify they fail**

```
pnpm test src/main/tts/service.test.ts
```

Expected: 3 new failures with messages like `svc.dispose is not a function`.

- [ ] **Step 3: Add the optional method to the port**

Replace the contents of `src/main/tts/engine.ts` with:

```ts
export interface TtsResult {
  samples: Float32Array;
  sampleRate: number;
}

export interface TtsEngine {
  /**
   * Synthesize `text` into PCM. Honors `signal` — must reject with an
   * AbortError-shaped error if aborted: create a regular `Error` and set
   * `err.name = 'AbortError'`.
   */
  synthesize(text: string, signal?: AbortSignal): Promise<TtsResult>;

  /**
   * Tear down any persistent resources (worker subprocesses, native handles).
   * Optional — adapters with no persistent state may omit it. Must be idempotent.
   */
  dispose?(): Promise<void>;
}
```

- [ ] **Step 4: Add `dispose()` to `TtsService`**

In `src/main/tts/service.ts`, add a private flag at the top of the class (next to `disabled`):

```ts
  private disposed = false;
```

Then add the method after `disable(reason: string): void { ... }`:

```ts
  /**
   * Tear down the service for app shutdown. Calls stop() then engine.dispose()
   * if the engine implements it. Idempotent.
   */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    if (this.engine.dispose) {
      await this.engine.dispose();
    }
  }
```

- [ ] **Step 5: Run the tests**

```
pnpm test src/main/tts/service.test.ts
```

Expected: all green (including pre-existing tests).

- [ ] **Step 6: Run the full test suite + typecheck**

```
pnpm test && pnpm typecheck
```

Expected: 98/98 (95 existing + 3 new). Typecheck clean.

- [ ] **Step 7: Commit**

```
git add src/main/tts/engine.ts src/main/tts/service.ts src/main/tts/service.test.ts
git commit -m "feat(tts): add optional dispose() to TtsEngine port + TtsService"
```

---

### Task 2: Extract `findNodeBin` to a shared util

**Files:**
- Create: `src/main/tts/node-bin.ts`
- Modify: `src/main/tts/subprocess-engine.ts`

DRY refactor: `WorkerTtsEngine` needs the same node-binary lookup. Pull it out before adding a second consumer.

- [ ] **Step 1: Create `node-bin.ts` with the existing logic**

Create `src/main/tts/node-bin.ts`:

```ts
import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/**
 * Locate a vanilla Node.js binary on the system.
 *
 * Why not `process.execPath`? Inside Electron, that points at the Electron
 * binary itself, whose V8 build rejects external buffers (the Float32Array
 * sherpa-onnx-node returns). ELECTRON_RUN_AS_NODE=1 does NOT help — the V8
 * guard is baked in regardless of whether Chromium boots. We need an actual
 * Node binary installed alongside Electron.
 *
 * Lookup order: HUMANOIDE_NODE_BIN env override → common Mac install paths
 * → PATH-relative `node`. Throws if nothing is found.
 */
export function findNodeBin(): string {
  const override = process.env['HUMANOIDE_NODE_BIN'];
  if (override) {
    if (!existsSync(override)) {
      throw new Error(`HUMANOIDE_NODE_BIN points at non-existent path: ${override}`);
    }
    return override;
  }
  const candidates = [
    '/opt/homebrew/bin/node',
    '/usr/local/bin/node',
    '/usr/bin/node',
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  const pathEnv = process.env['PATH'] ?? '';
  for (const dir of pathEnv.split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, 'node');
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(
    'Could not find a Node.js binary. Install Node 20+ (e.g. `brew install node`) or set HUMANOIDE_NODE_BIN.',
  );
}
```

- [ ] **Step 2: Update `subprocess-engine.ts` to import from `node-bin.ts`**

In `src/main/tts/subprocess-engine.ts`:

Replace the top-of-file `import { existsSync } from 'node:fs'; import { delimiter, join } from 'node:path';` block — keep what's still needed (`existsSync` is used by the default `fsExists`; `join` is used by `assertVoiceAvailable`) and drop `delimiter`. Add:

```ts
import { findNodeBin } from './node-bin';
```

Then delete the entire local `function findNodeBin(): string { ... }` definition (the JSDoc comment block + body, ~26 lines).

Final import block at the top of `subprocess-engine.ts`:

```ts
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type { TtsEngine, TtsResult } from './engine';
import { findNodeBin } from './node-bin';
```

The rest of the file (class `SubprocessTtsEngine`, the call `this.nodeBin = opts.nodeBin ?? findNodeBin();`) is unchanged — same function name, same signature, same behavior.

- [ ] **Step 3: Run the existing subprocess-engine tests**

```
pnpm test src/main/tts/subprocess-engine.test.ts
```

Expected: 6/6 green — unchanged behavior.

- [ ] **Step 4: Run typecheck**

```
pnpm typecheck
```

Expected: clean.

- [ ] **Step 5: Commit**

```
git add src/main/tts/node-bin.ts src/main/tts/subprocess-engine.ts
git commit -m "refactor(tts): extract findNodeBin to shared util"
```

---

### Task 3: `WorkerTtsEngine` skeleton + lazy spawn (Test 1)

**Files:**
- Create: `src/main/tts/worker-engine.ts`
- Create: `src/main/tts/worker-engine.test.ts`

Write the lazy-spawn test first against an empty stub, then implement minimal code.

- [ ] **Step 1: Write the failing test (Test 1 — lazy spawn)**

Create `src/main/tts/worker-engine.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { WorkerTtsEngine } from './worker-engine';

const VOICE_DIR = '/tmp/fake-voice';
const SCRIPT_PATH = '/tmp/fake-tts-worker.mjs';

interface FakeChild extends EventEmitter {
  stdin: { write: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn>; destroyed: boolean };
  stdout: PassThrough;
  stderr: PassThrough;
  killed: boolean;
  kill: (sig?: NodeJS.Signals) => boolean;
}

function makeFakeChild(): FakeChild {
  const ee = new EventEmitter() as FakeChild;
  ee.stdin = {
    write: vi.fn().mockReturnValue(true),
    end: vi.fn(),
    destroyed: false,
  };
  ee.stdout = new PassThrough();
  ee.stderr = new PassThrough();
  ee.killed = false;
  ee.kill = (_sig?: NodeJS.Signals) => {
    ee.killed = true;
    return true;
  };
  return ee;
}

function makeSpawnFn(child: FakeChild) {
  return vi.fn().mockReturnValue(child);
}

describe('WorkerTtsEngine', () => {
  it('does not spawn at construction; spawns lazily on first synthesize()', async () => {
    const child = makeFakeChild();
    const spawnFn = makeSpawnFn(child);
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: spawnFn as any,
    });

    expect(spawnFn).not.toHaveBeenCalled();

    const p = engine.synthesize('hello');
    // READY then DONE
    setImmediate(() => {
      child.stdout.write('{"kind":"ready","sampleRate":22050}\n');
      child.stdout.write('{"kind":"done","id":1,"ok":true}\n');
    });
    await p;

    expect(spawnFn).toHaveBeenCalledTimes(1);
    const [bin, args] = spawnFn.mock.calls[0]!;
    expect(bin).toBe('/usr/bin/node');
    expect(args).toContain(SCRIPT_PATH);
    expect(args).toContain('--voice-dir');
    expect(args).toContain(VOICE_DIR);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

```
pnpm test src/main/tts/worker-engine.test.ts
```

Expected: FAIL with `Cannot find module './worker-engine'` or similar.

- [ ] **Step 3: Write the minimal implementation**

Create `src/main/tts/worker-engine.ts`:

```ts
import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface, type Interface as ReadlineInterface } from 'node:readline';
import type { TtsEngine, TtsResult } from './engine';
import { findNodeBin } from './node-bin';

export interface WorkerTtsEngineOptions {
  /** Directory containing model.onnx, tokens.txt, config.json, espeak-ng-data/. */
  voiceDir: string;
  /** Absolute path to scripts/tts-worker.mjs. */
  scriptPath: string;
  /** Default speech rate (>1 faster, <1 slower). Default 1.0. */
  speed?: number;
  /** Vanilla Node binary. Defaults to findNodeBin() lookup. */
  nodeBin?: string;
  /** Injection seam for tests. Defaults to node:child_process spawn. */
  spawnFn?: typeof spawn;
  /** Forwarded to the controller as a SystemEvent when the worker emits `{kind:"log"}`. */
  sendLog?: (channel: string, payload: unknown) => void;
}

interface InflightSlot {
  id: number;
  resolve: (r: TtsResult) => void;
  reject: (err: Error) => void;
  signal?: AbortSignal;
  abortListener?: () => void;
}

const PLAYED_EXTERNALLY_SAMPLE_RATE = 22050;

export class WorkerTtsEngine implements TtsEngine {
  private readonly voiceDir: string;
  private readonly scriptPath: string;
  private readonly speed: number;
  private readonly nodeBin: string;
  private readonly spawnFn: typeof spawn;
  private readonly sendLog?: (channel: string, payload: unknown) => void;

  private worker: ChildProcess | null = null;
  private workerReady: Promise<void> | null = null;
  private readline: ReadlineInterface | null = null;
  private stderrBuf = '';
  private inflight: InflightSlot | null = null;
  private synthChain: Promise<unknown> = Promise.resolve();
  private nextId = 0;
  private disposed = false;

  constructor(opts: WorkerTtsEngineOptions) {
    this.voiceDir = opts.voiceDir;
    this.scriptPath = opts.scriptPath;
    this.speed = opts.speed ?? 1.0;
    this.nodeBin = opts.nodeBin ?? findNodeBin();
    this.spawnFn = opts.spawnFn ?? spawn;
    this.sendLog = opts.sendLog;
  }

  async synthesize(text: string, signal?: AbortSignal): Promise<TtsResult> {
    if (this.disposed) throw new Error('disposed');
    if (signal?.aborted) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }
    await this.ensureWorker();
    // Serialize: each call waits for the previous synth to settle before
    // writing its synth line. Production has a single in-flight via TtsService,
    // but the chain makes the engine correct under concurrent callers too.
    const task = this.synthChain
      .catch(() => {})
      .then(() => this.runSingleSynth(text, signal));
    this.synthChain = task.catch(() => {});
    return task;
  }

  private runSingleSynth(text: string, signal?: AbortSignal): Promise<TtsResult> {
    if (this.disposed) return Promise.reject(new Error('disposed'));
    if (signal?.aborted) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      return Promise.reject(err);
    }
    const id = ++this.nextId;
    return new Promise<TtsResult>((resolve, reject) => {
      this.inflight = { id, resolve, reject, signal };
      this.writeLine({ cmd: 'synth', id, text, rate: this.speed });
    });
  }

  private ensureWorker(): Promise<void> {
    if (this.worker && this.workerReady) return this.workerReady;
    const child = this.spawnFn(this.nodeBin, [
      this.scriptPath,
      '--voice-dir', this.voiceDir,
    ], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.worker = child;
    this.stderrBuf = '';
    this.readline = createInterface({ input: child.stdout! });
    this.workerReady = new Promise<void>((resolve, reject) => {
      const onReadyLine = (line: string) => {
        try {
          const msg = JSON.parse(line) as { kind?: string };
          if (msg.kind === 'ready') {
            this.readline!.off('line', onReadyLine);
            this.readline!.on('line', this.handleLine);
            resolve();
            return;
          }
        } catch {
          // ignore non-JSON pre-ready noise
        }
      };
      this.readline!.on('line', onReadyLine);
      child.stderr?.on('data', (chunk: Buffer | string) => {
        this.stderrBuf += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      });
      child.on('exit', () => {
        const stderr = this.stderrBuf.trim();
        this.worker = null;
        this.workerReady = null;
        if (this.inflight) {
          const slot = this.inflight;
          this.inflight = null;
          slot.reject(new Error(`worker exited unexpectedly: ${stderr || 'no stderr'}`));
        } else {
          // Pre-ready exit: reject the workerReady promise (this handler runs
          // before resolve was called).
          reject(new Error(stderr || 'worker exited before ready'));
        }
      });
    });
    return this.workerReady;
  }

  private handleLine = (line: string): void => {
    let msg: { kind?: string; id?: number; ok?: boolean; err?: string; level?: string; msg?: string };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.kind === 'done' && typeof msg.id === 'number') {
      if (!this.inflight || this.inflight.id !== msg.id) return;
      const slot = this.inflight;
      this.inflight = null;
      if (slot.signal && slot.abortListener) {
        slot.signal.removeEventListener('abort', slot.abortListener);
      }
      if (msg.ok) {
        slot.resolve({ samples: new Float32Array(0), sampleRate: PLAYED_EXTERNALLY_SAMPLE_RATE });
      } else {
        const err = new Error(msg.err ?? 'unknown synth error');
        if (msg.err === 'aborted') err.name = 'AbortError';
        slot.reject(err);
      }
      return;
    }
    if (msg.kind === 'log' && this.sendLog) {
      this.sendLog('controller:system-event', {
        text: `tts-worker: ${msg.msg ?? ''}`,
        level: msg.level === 'error' ? 'tool' : 'tool',
      });
    }
  };

  private writeLine(obj: Record<string, unknown>): void {
    if (!this.worker || !this.worker.stdin) return;
    try {
      this.worker.stdin.write(JSON.stringify(obj) + '\n');
    } catch {
      /* worker stdin closed; exit handler will reject inflight */
    }
  }
}
```

- [ ] **Step 4: Run the test to verify it passes**

```
pnpm test src/main/tts/worker-engine.test.ts
```

Expected: 1/1 PASS.

- [ ] **Step 5: Run typecheck**

```
pnpm typecheck
```

Expected: clean.

- [ ] **Step 6: Commit**

```
git add src/main/tts/worker-engine.ts src/main/tts/worker-engine.test.ts
git commit -m "feat(tts): WorkerTtsEngine skeleton + lazy spawn test"
```

---

### Task 4: READY handshake + init failure (Tests 2, 3)

**Files:**
- Modify: `src/main/tts/worker-engine.test.ts`
- Modify: `src/main/tts/worker-engine.ts` (no change expected — tests should pass against Task 3's code)

The implementation from Task 3 already supports READY and init-failure paths. Add the explicit tests to lock them in.

- [ ] **Step 1: Write the two tests**

Append inside the `describe('WorkerTtsEngine', ...)` block in `worker-engine.test.ts`:

```ts
  it('synthesize() does not resolve until the worker emits {kind:"ready"}', async () => {
    const child = makeFakeChild();
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: makeSpawnFn(child) as any,
    });

    const p = engine.synthesize('hi');
    // No READY yet — synth line should NOT have been written.
    await new Promise(r => setImmediate(r));
    expect(child.stdin.write).not.toHaveBeenCalled();

    // Send READY, then DONE.
    child.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    await new Promise(r => setImmediate(r));
    expect(child.stdin.write).toHaveBeenCalledTimes(1);
    const firstWrite = (child.stdin.write.mock.calls[0]![0] as string);
    expect(firstWrite).toMatch(/"cmd":"synth"/);

    child.stdout.write('{"kind":"done","id":1,"ok":true}\n');
    const result = await p;
    expect(result.samples.length).toBe(0);
    expect(result.sampleRate).toBe(22050);
  });

  it('rejects the first synth with buffered stderr when worker exits before READY', async () => {
    const child = makeFakeChild();
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: makeSpawnFn(child) as any,
    });

    const p = engine.synthesize('hi');
    setImmediate(() => {
      child.stderr.write('tts-worker: sherpa module not found\n');
      child.emit('exit', 1, null);
    });
    await expect(p).rejects.toThrow(/sherpa module not found/);
  });
```

- [ ] **Step 2: Run the tests**

```
pnpm test src/main/tts/worker-engine.test.ts
```

Expected: 3/3 PASS (Test 1 from Task 3 + the two new ones).

- [ ] **Step 3: Commit**

```
git add src/main/tts/worker-engine.test.ts
git commit -m "test(tts): READY handshake + init-failure cases for WorkerTtsEngine"
```

---

### Task 5: Happy path + synth error (Tests 4, 5)

**Files:**
- Modify: `src/main/tts/worker-engine.test.ts` (no engine changes expected)

The engine code from Task 3 covers these. Lock in with explicit tests.

- [ ] **Step 1: Write the two tests**

Append:

```ts
  it('writes a synth command with id/text/rate and resolves on {ok:true}', async () => {
    const child = makeFakeChild();
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      speed: 1.3,
      nodeBin: '/usr/bin/node',
      spawnFn: makeSpawnFn(child) as any,
    });

    const p = engine.synthesize('hello world');
    setImmediate(() => {
      child.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    });
    // wait for synth line to flush, then send DONE
    await new Promise(r => setTimeout(r, 5));
    child.stdout.write('{"kind":"done","id":1,"ok":true}\n');
    const result = await p;

    const writtenLines = child.stdin.write.mock.calls.map(c => c[0] as string);
    const synthLine = writtenLines.find(l => l.includes('"cmd":"synth"'));
    expect(synthLine).toBeDefined();
    const parsed = JSON.parse(synthLine!);
    expect(parsed).toMatchObject({ cmd: 'synth', id: 1, text: 'hello world', rate: 1.3 });
    expect(result.samples.length).toBe(0);
  });

  it('rejects with a plain Error (not AbortError) on {ok:false, err:"<msg>"}', async () => {
    const child = makeFakeChild();
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: makeSpawnFn(child) as any,
    });

    const p = engine.synthesize('hi');
    setImmediate(() => {
      child.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    });
    await new Promise(r => setTimeout(r, 5));
    child.stdout.write('{"kind":"done","id":1,"ok":false,"err":"afplay crashed"}\n');

    await expect(p).rejects.toMatchObject({ message: 'afplay crashed' });
    await expect(p).rejects.not.toMatchObject({ name: 'AbortError' });
  });
```

- [ ] **Step 2: Run the tests**

```
pnpm test src/main/tts/worker-engine.test.ts
```

Expected: 5/5 PASS.

- [ ] **Step 3: Commit**

```
git add src/main/tts/worker-engine.test.ts
git commit -m "test(tts): happy path + synth-error cases for WorkerTtsEngine"
```

---

### Task 6: Abort wiring (Test 6)

**Files:**
- Modify: `src/main/tts/worker-engine.ts`
- Modify: `src/main/tts/worker-engine.test.ts`

The Task 3 skeleton stores `signal` in the inflight slot but does NOT yet wire the abort listener. Add it.

- [ ] **Step 1: Write the failing test**

Append:

```ts
  it('writes {cmd:"abort", id} on signal.abort() and rejects with AbortError', async () => {
    const child = makeFakeChild();
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: makeSpawnFn(child) as any,
    });
    const ac = new AbortController();
    const p = engine.synthesize('hi', ac.signal);
    setImmediate(() => {
      child.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    });
    await new Promise(r => setTimeout(r, 5));
    ac.abort();
    // The engine should have written an abort line.
    await new Promise(r => setImmediate(r));
    const writtenLines = child.stdin.write.mock.calls.map(c => c[0] as string);
    expect(writtenLines.some(l => l.includes('"cmd":"abort"') && l.includes('"id":1'))).toBe(true);

    // Worker reports back the aborted done line.
    child.stdout.write('{"kind":"done","id":1,"ok":false,"err":"aborted"}\n');
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('rejects immediately with AbortError when signal is pre-aborted, without spawning', async () => {
    const spawnFn = vi.fn();
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: spawnFn as any,
    });
    const ac = new AbortController();
    ac.abort();
    await expect(engine.synthesize('hi', ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(spawnFn).not.toHaveBeenCalled();
  });
```

- [ ] **Step 2: Run the tests to verify the first one fails**

```
pnpm test src/main/tts/worker-engine.test.ts
```

Expected: the abort test FAILS (no abort line written); pre-aborted test PASSES (handled by existing top-of-synthesize guard).

- [ ] **Step 3: Wire the abort listener**

In `src/main/tts/worker-engine.ts`, edit `runSingleSynth` (the private helper added in Task 3) to install the abort listener. Replace its body with:

```ts
  private runSingleSynth(text: string, signal?: AbortSignal): Promise<TtsResult> {
    if (this.disposed) return Promise.reject(new Error('disposed'));
    if (signal?.aborted) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      return Promise.reject(err);
    }
    const id = ++this.nextId;
    return new Promise<TtsResult>((resolve, reject) => {
      const abortListener = () => {
        if (this.inflight?.id !== id) return;   // already settled
        this.writeLine({ cmd: 'abort', id });
      };
      this.inflight = { id, resolve, reject, signal, abortListener };
      if (signal) {
        signal.addEventListener('abort', abortListener, { once: true });
      }
      this.writeLine({ cmd: 'synth', id, text, rate: this.speed });
    });
  }
```

- [ ] **Step 4: Run the tests to verify they pass**

```
pnpm test src/main/tts/worker-engine.test.ts
```

Expected: 7/7 PASS.

- [ ] **Step 5: Commit**

```
git add src/main/tts/worker-engine.ts src/main/tts/worker-engine.test.ts
git commit -m "feat(tts): wire AbortSignal to worker abort cmd"
```

---

### Task 7: Concurrent first synth (Test 7)

**Files:**
- Modify: `src/main/tts/worker-engine.test.ts` (no engine changes expected — `ensureWorker` already shares its promise)

- [ ] **Step 1: Write the test**

Append:

```ts
  it('shares the ensureWorker promise across concurrent first calls — only one spawn', async () => {
    const child = makeFakeChild();
    const spawnFn = makeSpawnFn(child);
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: spawnFn as any,
    });

    const p1 = engine.synthesize('one');
    const p2 = engine.synthesize('two');
    expect(spawnFn).toHaveBeenCalledTimes(1);

    setImmediate(() => {
      child.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    });
    await new Promise(r => setTimeout(r, 5));
    child.stdout.write('{"kind":"done","id":1,"ok":true}\n');
    await p1;
    child.stdout.write('{"kind":"done","id":2,"ok":true}\n');
    await p2;

    expect(spawnFn).toHaveBeenCalledTimes(1);
  });
```

- [ ] **Step 2: Run the test**

```
pnpm test src/main/tts/worker-engine.test.ts
```

Expected: 8/8 PASS. The serialization comes from Task 3's `synthChain` field: each call enqueues behind the previous synth's resolution before writing its `synth` line, so the second synth doesn't write or overwrite `inflight` until the first `done` line lands.

- [ ] **Step 3: Commit**

```
git add src/main/tts/worker-engine.test.ts
git commit -m "test(tts): concurrent first synth shares one spawn"
```

---

### Task 8: Unexpected exit + lazy respawn (Tests 8, 9)

**Files:**
- Modify: `src/main/tts/worker-engine.test.ts` (no engine changes expected)

- [ ] **Step 1: Write the two tests**

Append:

```ts
  it('rejects the in-flight synth with stderr when the worker exits unexpectedly', async () => {
    const child = makeFakeChild();
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: makeSpawnFn(child) as any,
    });
    const p = engine.synthesize('hi');
    setImmediate(() => {
      child.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    });
    await new Promise(r => setTimeout(r, 5));
    child.stderr.write('sherpa segfault\n');
    child.emit('exit', null, 'SIGSEGV');
    await expect(p).rejects.toThrow(/worker exited unexpectedly:.*sherpa segfault/);
  });

  it('respawns lazily on the next synthesize() after an unexpected exit', async () => {
    const firstChild = makeFakeChild();
    const secondChild = makeFakeChild();
    const spawnFn = vi.fn()
      .mockReturnValueOnce(firstChild)
      .mockReturnValueOnce(secondChild);
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: spawnFn as any,
    });

    const p1 = engine.synthesize('one');
    setImmediate(() => {
      firstChild.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    });
    await new Promise(r => setTimeout(r, 5));
    firstChild.emit('exit', null, 'SIGSEGV');
    await expect(p1).rejects.toThrow(/worker exited unexpectedly/);

    expect(spawnFn).toHaveBeenCalledTimes(1);

    const p2 = engine.synthesize('two');
    expect(spawnFn).toHaveBeenCalledTimes(2);
    setImmediate(() => {
      secondChild.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    });
    await new Promise(r => setTimeout(r, 5));
    secondChild.stdout.write('{"kind":"done","id":2,"ok":true}\n');
    await p2;
  });
```

- [ ] **Step 2: Run the tests**

```
pnpm test src/main/tts/worker-engine.test.ts
```

Expected: 10/10 PASS.

- [ ] **Step 3: Commit**

```
git add src/main/tts/worker-engine.test.ts
git commit -m "test(tts): unexpected exit rejects inflight + lazy respawn"
```

---

### Task 9: `dispose()` with grace + escalation (Test 10)

**Files:**
- Modify: `src/main/tts/worker-engine.ts`
- Modify: `src/main/tts/worker-engine.test.ts`

- [ ] **Step 1: Write the failing test**

Append (uses fake timers — keep within a single `it` block so the env doesn't leak):

```ts
  it('dispose() writes {cmd:"quit"}, escalates to SIGTERM after grace, idempotent, rejects inflight', async () => {
    const child = makeFakeChild();
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: makeSpawnFn(child) as any,
    });

    // Setup phase uses REAL timers (readline + stdin pipeline relies on Node I/O ticks).
    const p = engine.synthesize('hi');
    child.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    await new Promise(r => setTimeout(r, 5));     // let synth line flush

    // Switch to fake timers for the escalation timing.
    vi.useFakeTimers();
    try {
      const killSpy = vi.spyOn(child, 'kill');
      const disposeP = engine.dispose();

      // quit line was written synchronously inside dispose.
      const writtenLines = child.stdin.write.mock.calls.map(c => c[0] as string);
      expect(writtenLines.some(l => l.includes('"cmd":"quit"'))).toBe(true);

      // Inflight is rejected synchronously (await drains the microtask).
      await expect(p).rejects.toThrow(/disposed/);

      // Advance past the 500 ms grace; SIGTERM should fire.
      await vi.advanceTimersByTimeAsync(500);
      expect(killSpy).toHaveBeenCalledWith('SIGTERM');

      // Advance another 500 ms; SIGKILL.
      await vi.advanceTimersByTimeAsync(500);
      expect(killSpy).toHaveBeenCalledWith('SIGKILL');

      // Simulate worker exit so dispose() resolves.
      child.emit('exit', null, 'SIGKILL');
      await disposeP;

      // Idempotent second call.
      await expect(engine.dispose()).resolves.toBeUndefined();

      // Post-dispose synth throws.
      await expect(engine.synthesize('post')).rejects.toThrow(/disposed/);
    } finally {
      vi.useRealTimers();
    }
  });
```

- [ ] **Step 2: Run the test to verify it fails**

```
pnpm test src/main/tts/worker-engine.test.ts
```

Expected: FAIL with `engine.dispose is not a function`.

- [ ] **Step 3: Implement `dispose()`**

In `src/main/tts/worker-engine.ts`, add the method to the class (after `writeLine`):

```ts
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;

    if (this.inflight) {
      const slot = this.inflight;
      this.inflight = null;
      if (slot.signal && slot.abortListener) {
        slot.signal.removeEventListener('abort', slot.abortListener);
      }
      slot.reject(new Error('disposed'));
    }

    const worker = this.worker;
    if (!worker) return;

    this.writeLine({ cmd: 'quit' });

    await new Promise<void>(resolve => {
      let exited = false;
      const sigtermTimer = setTimeout(() => {
        if (!exited) {
          try { worker.kill('SIGTERM'); } catch { /* ignore */ }
        }
      }, 500);
      const sigkillTimer = setTimeout(() => {
        if (!exited) {
          try { worker.kill('SIGKILL'); } catch { /* ignore */ }
        }
      }, 1000);
      worker.once('exit', () => {
        exited = true;
        clearTimeout(sigtermTimer);
        clearTimeout(sigkillTimer);
        resolve();
      });
    });

    this.worker = null;
    this.workerReady = null;
  }
```

- [ ] **Step 4: Run the test**

```
pnpm test src/main/tts/worker-engine.test.ts
```

Expected: 11/11 PASS.

- [ ] **Step 5: Commit**

```
git add src/main/tts/worker-engine.ts src/main/tts/worker-engine.test.ts
git commit -m "feat(tts): WorkerTtsEngine.dispose() with grace + escalation"
```

---

### Task 10: log-line forwarding (Test 11)

**Files:**
- Modify: `src/main/tts/worker-engine.test.ts` (no engine changes expected — `handleLine` already calls `sendLog`)

- [ ] **Step 1: Write the test**

Append:

```ts
  it('forwards {kind:"log"} lines to sendLog as controller:system-event', async () => {
    const child = makeFakeChild();
    const sendLog = vi.fn();
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: makeSpawnFn(child) as any,
      sendLog,
    });

    const p = engine.synthesize('hi');
    setImmediate(() => {
      child.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    });
    await new Promise(r => setTimeout(r, 5));
    child.stdout.write('{"kind":"log","level":"warn","msg":"slow synth"}\n');
    child.stdout.write('{"kind":"done","id":1,"ok":true}\n');
    await p;

    expect(sendLog).toHaveBeenCalledWith('controller:system-event', expect.objectContaining({
      text: expect.stringContaining('slow synth'),
    }));
  });
```

- [ ] **Step 2: Run the test**

```
pnpm test src/main/tts/worker-engine.test.ts
```

Expected: 12/12 PASS.

- [ ] **Step 3: Run typecheck + full test suite**

```
pnpm typecheck && pnpm test
```

Expected: all green; total test count ≈ 110 (95 existing + 3 service.dispose + 12 worker-engine).

- [ ] **Step 4: Commit**

```
git add src/main/tts/worker-engine.test.ts
git commit -m "test(tts): WorkerTtsEngine forwards log lines to sendLog"
```

---

### Task 11: Worker script `scripts/tts-worker.mjs`

**Files:**
- Create: `scripts/tts-worker.mjs`

No unit tests for this file; verified by the engine tests (which simulate the protocol) and a manual CLI smoke (Task 13).

- [ ] **Step 1: Create the worker script**

```js
#!/usr/bin/env node
// Long-lived TTS worker. Loads sherpa-onnx-node once, then accepts newline-
// delimited JSON commands on stdin:
//   {cmd:"synth", id, text, rate}  → synthesize + play; emits {kind:"done", id, ok, err?}
//   {cmd:"abort", id}              → kills in-flight afplay for that id
//   {cmd:"quit"}                   → drains current synth, exits 0
// On startup emits {kind:"ready", sampleRate}.
// stderr is reserved for unrecoverable startup errors only.

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

function parseArgs(argv) {
  const out = { voiceDir: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--voice-dir') out.voiceDir = argv[++i] ?? '';
  }
  return out;
}

function fail(msg, code = 1) {
  process.stderr.write(`tts-worker: ${msg}\n`);
  process.exit(code);
}

const args = parseArgs(process.argv.slice(2));
if (!args.voiceDir) fail('missing --voice-dir');

const model = join(args.voiceDir, 'model.onnx');
const tokens = join(args.voiceDir, 'tokens.txt');
const config = join(args.voiceDir, 'config.json');
const espeakDir = join(args.voiceDir, 'espeak-ng-data');
if (!existsSync(model) || !existsSync(tokens) || !existsSync(config) || !existsSync(espeakDir)) {
  fail(`TTS voice not found at ${args.voiceDir} (need model.onnx, tokens.txt, config.json, espeak-ng-data/)`);
}

const sherpa = await import('sherpa-onnx-node');
const Ctor = sherpa.OfflineTts ?? sherpa.default?.OfflineTts;
const writeWave = sherpa.writeWave ?? sherpa.default?.writeWave;
if (!Ctor) fail('sherpa-onnx-node: OfflineTts constructor not found');
if (typeof writeWave !== 'function') fail('sherpa-onnx-node: writeWave not found');

const tts = new Ctor({
  model: {
    vits: { model, tokens, dataDir: espeakDir },
    debug: false,
    provider: 'cpu',
  },
  maxNumSentences: 1,
});

const sampleRate = tts.sampleRate ?? 22050;

let currentSynthId = null;
let currentAfplay = null;
let synthChain = Promise.resolve();
let shuttingDown = false;

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function safeShutdown(code) {
  shuttingDown = true;
  if (currentAfplay && !currentAfplay.killed) {
    try { currentAfplay.kill('SIGTERM'); } catch { /* ignore */ }
  }
  process.exit(code);
}

process.on('SIGTERM', () => safeShutdown(143));
process.on('SIGINT',  () => safeShutdown(130));
process.stdin.on('close', () => safeShutdown(0));

async function handleSynth({ id, text, rate }) {
  if (shuttingDown) {
    emit({ kind: 'done', id, ok: false, err: 'shutting-down' });
    return;
  }
  currentSynthId = id;
  let workDir = null;
  try {
    const out = tts.generate({ text, sid: 0, speed: rate });
    if (!out || !out.samples || !out.sampleRate) {
      emit({ kind: 'done', id, ok: false, err: 'sherpa generate() returned empty result' });
      return;
    }
    workDir = mkdtempSync(join(tmpdir(), 'humanoide-tts-'));
    const wavPath = join(workDir, 'utt.wav');
    const wrote = writeWave(wavPath, { samples: out.samples, sampleRate: out.sampleRate });
    if (!wrote) {
      emit({ kind: 'done', id, ok: false, err: 'writeWave returned false' });
      return;
    }
    await new Promise((resolve, reject) => {
      currentAfplay = spawn('afplay', [wavPath], { stdio: 'ignore' });
      currentAfplay.on('error', err => reject(err));
      currentAfplay.on('exit', (code, signal) => {
        const wasMe = currentAfplay;
        currentAfplay = null;
        if (signal === 'SIGTERM' || signal === 'SIGINT') {
          // Aborted by us via abort cmd.
          resolve('aborted');
          return;
        }
        if (code === 0) resolve('ok');
        else reject(new Error(`afplay exited with code ${code}`));
        void wasMe;
      });
    }).then(outcome => {
      if (outcome === 'aborted') {
        emit({ kind: 'done', id, ok: false, err: 'aborted' });
      } else {
        emit({ kind: 'done', id, ok: true });
      }
    }, err => {
      emit({ kind: 'done', id, ok: false, err: err?.message ?? String(err) });
    });
  } catch (err) {
    emit({ kind: 'done', id, ok: false, err: err?.message ?? String(err) });
  } finally {
    currentSynthId = null;
    if (workDir) {
      try { rmSync(workDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
}

function handleAbort({ id }) {
  if (currentSynthId !== id) return;     // not the current synth — drop
  if (currentAfplay && !currentAfplay.killed) {
    try { currentAfplay.kill('SIGTERM'); } catch { /* ignore */ }
  }
}

function handleQuit() {
  // Wait for the current synth chain to settle, then exit 0.
  synthChain.finally(() => process.exit(0));
}

const rl = createInterface({ input: process.stdin });
rl.on('line', line => {
  let cmd;
  try { cmd = JSON.parse(line); }
  catch { return; }
  if (cmd.cmd === 'synth') {
    synthChain = synthChain.then(() => handleSynth(cmd));
  } else if (cmd.cmd === 'abort') {
    handleAbort(cmd);
  } else if (cmd.cmd === 'quit') {
    handleQuit();
  }
});

emit({ kind: 'ready', sampleRate });
```

- [ ] **Step 2: Make the file executable (cosmetic; we spawn explicitly)**

```
chmod +x scripts/tts-worker.mjs
```

- [ ] **Step 3: Standalone CLI smoke (manual, but cheap)**

Run from the repo root:

```
printf '%s\n' '{"cmd":"synth","id":1,"text":"hello worker smoke","rate":1.0}' '{"cmd":"quit"}' \
  | /opt/homebrew/bin/node scripts/tts-worker.mjs --voice-dir resources/voices/en_US-ryan-high
```

Expected stdout: one `{"kind":"ready",...}` line, then one `{"kind":"done","id":1,"ok":true}` line. Audible "hello worker smoke" through the speakers. Exit code 0.

If it doesn't speak, check `pgrep -f tts-worker.mjs` to ensure it actually exited (it should be gone immediately after `quit`).

- [ ] **Step 4: Commit**

```
git add scripts/tts-worker.mjs
git commit -m "feat(tts): long-lived worker script with JSON-line stdio protocol"
```

---

### Task 12: Factory wiring + Electron `before-quit` hook

**Files:**
- Modify: `src/main/tts/index.ts`
- Modify: `src/main/index.ts`

- [ ] **Step 1: Update the factory**

Replace the contents of `src/main/tts/index.ts` with:

```ts
import { WorkerTtsEngine } from './worker-engine';
import { TtsService } from './service';

export { SherpaTtsEngine } from './sherpa-engine';
export { SubprocessTtsEngine } from './subprocess-engine';
export { WorkerTtsEngine } from './worker-engine';
export { TtsService } from './service';
export type { TtsEngine, TtsResult } from './engine';

let utteranceCounter = 0;

export function nextUtteranceId(): number {
  utteranceCounter += 1;
  return utteranceCounter;
}

export interface CreateTtsServiceOptions {
  voiceDir: string;
  /** Absolute path to scripts/tts-worker.mjs. */
  scriptPath: string;
  disabled?: boolean;
  speed?: number;
  sendToNarration: (channel: string, payload: unknown) => void;
  sendToController: (channel: string, payload: unknown) => void;
}

export function createTtsService(opts: CreateTtsServiceOptions): TtsService {
  const engine = new WorkerTtsEngine({
    voiceDir: opts.voiceDir,
    scriptPath: opts.scriptPath,
    speed: opts.speed,
    sendLog: opts.sendToController,
  });
  const svc = new TtsService({
    engine,
    sendToNarration: opts.sendToNarration,
    sendToController: opts.sendToController,
    // Worker engine plays audio as a side effect; no PCM to hold on pause.
    // Always abort in-flight on pause (matches today's SubprocessTtsEngine wiring).
    holdOnPauseRace: false,
  });
  if (opts.disabled) svc.disable('disabled via HUMANOIDE_TTS_DISABLED');
  return svc;
}
```

- [ ] **Step 2: Update `resolveScriptPath()` in `src/main/index.ts`**

In `src/main/index.ts`, find `resolveScriptPath()` (right after `resolveVoiceDir`) and change the script filename from `tts-speak.mjs` to `tts-worker.mjs` in both branches (packaged + dev).

Open `src/main/index.ts` and locate the function. Replace any occurrence of `tts-speak.mjs` with `tts-worker.mjs`. Sanity-check with:

```
grep -n 'tts-speak\|tts-worker' src/main/index.ts
```

Expected: only `tts-worker.mjs` references; no `tts-speak.mjs`.

- [ ] **Step 3: Wire `app.on('before-quit')`**

In `src/main/index.ts`, find where the `TtsService` instance is created and stored (look for `createTtsService(`). Note the variable name (likely `tts` or `ttsService`). Add this hook near the other `app.on(...)` handlers (e.g., next to `app.on('window-all-closed', ...)`):

```ts
let ttsDisposed = false;
app.on('before-quit', async (e) => {
  if (ttsDisposed) return;
  e.preventDefault();
  ttsDisposed = true;
  try {
    await tts.dispose();          // use the actual TtsService var name from this file
  } catch (err) {
    // Best-effort: log and continue with quit.
    console.error('tts.dispose() failed during before-quit:', err);
  }
  app.quit();
});
```

If the TtsService variable is in a narrower scope (created inside `app.whenReady().then(...)`), promote it to a module-level `let` so the hook can reach it:

```ts
let tts: import('./tts').TtsService | null = null;
// ...
app.whenReady().then(() => {
  tts = createTtsService({ ... });
  // ...
});
```

And guard the hook:

```ts
app.on('before-quit', async (e) => {
  if (ttsDisposed || !tts) return;
  e.preventDefault();
  ttsDisposed = true;
  try { await tts.dispose(); } catch (err) { console.error('tts.dispose() failed:', err); }
  app.quit();
});
```

Pick whichever matches the actual file layout — both are fine.

- [ ] **Step 4: Run the full test suite + typecheck + build**

```
pnpm typecheck && pnpm test && pnpm build
```

Expected: typecheck clean; all tests green (~110); `pnpm build` succeeds.

- [ ] **Step 5: Commit**

```
git add src/main/tts/index.ts src/main/index.ts
git commit -m "feat(tts): swap factory to WorkerTtsEngine + wire app.before-quit dispose"
```

---

### Task 13: README smoke + manual verification

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Update the standalone smoke section**

Open `README.md`. Find the section that mentions the standalone `tts-speak.mjs` smoke (search for `tts-speak.mjs`). Add the new worker smoke beside it (keep the old one — `SubprocessTtsEngine` is still in the repo for diagnostic use). Append (or replace, depending on existing structure):

```md
### TTS worker smoke (production engine)

Drive the long-lived worker directly from the shell:

\`\`\`
printf '%s\n' '{"cmd":"synth","id":1,"text":"hello worker smoke","rate":1.0}' '{"cmd":"quit"}' \
  | /opt/homebrew/bin/node scripts/tts-worker.mjs --voice-dir resources/voices/en_US-ryan-high
\`\`\`

Expected stdout: \`{"kind":"ready",...}\` then \`{"kind":"done","id":1,"ok":true}\`. Audible "hello worker smoke".
```

(Replace the surrounding triple-backticks in the actual README with normal markdown fences — the escaping above is just for this plan document.)

- [ ] **Step 2: Run the seven manual smokes**

Each line below is one check. Run them in `pnpm dev` (with `HUMANOIDE_AUTOSTART=1` if helpful) unless noted otherwise. Mark each ✅ or ❌; if any fail, fix and re-run.

1. **Cold-start hidden under kickoff** — start `pnpm dev`; first `narrate` speaks within demo setup time, no audible stall after the first utterance.
2. **Second-utterance latency** — measurably shorter than the first (count Mississippi: first ≈ 1–2 s, second ≤ ~0.3 s).
3. **No leak across 10 utterances** — emit 10 narrate calls in a row; `pgrep -f tts-worker.mjs` returns exactly one pid throughout.
4. **Pause cuts audio promptly** — mid-utterance, hit Pause in the controller; audio cuts within ~100 ms.
5. **Orphan check, three exit paths** —
   - `pnpm dev` then Ctrl+C → `pgrep -f tts-worker.mjs` returns nothing.
   - `pnpm dev` then Cmd+Q from the app → `pgrep -f tts-worker.mjs` returns nothing.
   - `pnpm dev`, find Electron main pid (`pgrep -f electron`), `kill -9 <pid>` → `pgrep -f tts-worker.mjs` returns nothing.
6. **HUMANOIDE_TTS_DISABLED=1** — `HUMANOIDE_TTS_DISABLED=1 pnpm dev` → no worker spawn (`pgrep -f tts-worker.mjs` returns nothing), captions still send.
7. **HUMANOIDE_TTS_RATE=1.3** — `HUMANOIDE_TTS_RATE=1.3 pnpm dev` → audibly faster.

- [ ] **Step 3: Commit the README update**

```
git add README.md
git commit -m "docs: standalone smoke for tts-worker.mjs"
```

- [ ] **Step 4: Final sanity sweep**

```
git status
pnpm typecheck && pnpm test
```

Expected: clean working tree; typecheck clean; tests green.

---

## Out of scope

- Cross-platform speaker abstraction (Linux/Windows).
- `playedExternally: true` flag replacing `Float32Array(0)` sentinel.
- Worker pool (N > 1).
- `@electron/rebuild` of `sherpa-onnx-node`.
- Deletion of `SubprocessTtsEngine`, `SherpaTtsEngine`, or `scripts/tts-speak.mjs` — all retained as documented fallbacks/diagnostics.

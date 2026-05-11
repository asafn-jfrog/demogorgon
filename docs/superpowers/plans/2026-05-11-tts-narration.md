# Live TTS Narration — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Speak every `narrate` / `narrate_verbatim` caption aloud via local, offline TTS (`sherpa-onnx-node` running a Piper-format VITS voice), played through the Narration window's audio output so Zoom "Share Sound" picks it up.

**Architecture:** Synthesis in the main process behind a `TtsEngine` port (Sherpa adapter today, swappable later). A `TtsService` orchestrator runs a single-worker, length-bounded synth queue and emits PCM over a new `NarrationAudio` IPC channel. A renderer-side `AudioQueue` plays buffers serially via a single `AudioContext`. Captions are sent immediately on `narrate()` (today's behavior); audio is fire-and-forget and may lag captions by ~200–500 ms. Pause cancels the current source and freezes the queue; resume kicks the next item; stop flushes. Every failure mode degrades to today's text-only behavior.

**Tech Stack:** Electron 32, React 18, Vite, electron-vite, vitest, zod, TypeScript, `sherpa-onnx-node`.

**Spec:** `docs/superpowers/specs/2026-05-11-tts-narration-design.md`

---

## File Map

**Create (12 files):**

- `src/main/tts/engine.ts` — `TtsEngine` port + `TtsResult` type.
- `src/main/tts/sherpa-engine.ts` — adapter wrapping `sherpa-onnx-node`.
- `src/main/tts/service.ts` — orchestrator: queue, worker, pause/resume/stop.
- `src/main/tts/fake-engine.ts` — deterministic `TtsEngine` for tests.
- `src/main/tts/index.ts` — factory + utterance-id counter.
- `src/renderer/narration/audio-queue.ts` — serial `AudioBufferSourceNode` chain.
- `scripts/fetch-voice.ts` — `pnpm setup-voice` (download model files).
- `resources/voices/.gitkeep`
- `resources/voices/LICENSE.txt` — Piper Amy voice CC-BY 4.0 attribution.
- `src/main/tts/service.test.ts`
- `src/main/tts/sherpa-engine.test.ts`
- `src/renderer/narration/audio-queue.test.ts`
- `tests/narrate-tool-tts.test.ts`
- `tests/tts-fallback.test.ts`

**Modify (8 files):**

- `src/shared/ipc-contracts.ts` — add `NarrationAudio` channel and payload type.
- `src/main/mcp/context.ts` — add `tts: TtsService` and `nextUtteranceId()`.
- `src/main/mcp/tools/narrate.ts` — fire `tts.speak(id, text)` after caption send.
- `src/main/index.ts` — instantiate `TtsService`, wire state machine, warmup.
- `src/preload/narration.ts` — expose `onAudio` listener.
- `src/renderer/narration/App.tsx` — mount `AudioQueue` on first render.
- `src/renderer/shared/ipc-bridge.ts` — expand `NarrationApi` with `onAudio`.
- `package.json` — `sherpa-onnx-node` dep + `setup-voice` script.
- `.gitignore` — ignore `resources/voices/*` except `.gitkeep` and `LICENSE.txt`.
- `README.md` — setup step, env flags, Zoom Share-Sound note.

---

## Task 1: Add `NarrationAudio` channel and payload type

**Why first:** The TtsService, preload, and renderer all reference the channel name and payload shape. Adding the type up front lets every later task import it.

**Files:**
- Modify: `src/shared/ipc-contracts.ts`

### Steps

- [ ] **Step 1.1: Add `NarrationAudio` to `CHANNELS`**

In `src/shared/ipc-contracts.ts`, in the `CHANNELS` object, add the new key in the `// Main → narration` section:

```ts
  // Main → narration
  NarrationCaption: 'narration:caption',
  NarrationAudio: 'narration:audio',
```

- [ ] **Step 1.2: Add `NarrationAudioPayload` discriminated union**

Append at the end of `src/shared/ipc-contracts.ts`:

```ts
export type NarrationAudioPayload =
  | { kind: 'play'; id: number; samples: Float32Array; sampleRate: number }
  | { kind: 'pause' }
  | { kind: 'resume' }
  | { kind: 'stop' };
```

(No zod schema — this is main→renderer one-way, no untrusted input, and `Float32Array` doesn't round-trip cleanly through zod.)

- [ ] **Step 1.3: Verify typecheck**

Run: `pnpm typecheck`
Expected: PASS (no behavioral change yet; unused channel/type is fine).

- [ ] **Step 1.4: Commit**

```bash
git add src/shared/ipc-contracts.ts
git commit -m "feat(tts): add NarrationAudio channel and payload type"
```

---

## Task 2: `TtsEngine` port and `FakeTtsEngine` for tests

**Files:**
- Create: `src/main/tts/engine.ts`
- Create: `src/main/tts/fake-engine.ts`

### Steps

- [ ] **Step 2.1: Write the port**

Create `src/main/tts/engine.ts`:

```ts
export interface TtsResult {
  samples: Float32Array;
  sampleRate: number;
}

export interface TtsEngine {
  /**
   * Synthesize `text` into PCM. Honors `signal` — must reject with an
   * AbortError-shaped error if aborted (e.g. `Object.assign(new Error('aborted'), { name: 'AbortError' })`).
   */
  synthesize(text: string, signal?: AbortSignal): Promise<TtsResult>;
}
```

- [ ] **Step 2.2: Write the fake**

Create `src/main/tts/fake-engine.ts`:

```ts
import type { TtsEngine, TtsResult } from './engine';

export interface FakeTtsEngineOptions {
  /** Delay before resolving each synthesize call (ms). Default 0. */
  delayMs?: number;
  /** Sample rate to report. Default 22050. */
  sampleRate?: number;
  /** Throw on synthesize? */
  throwOnSynthesize?: boolean;
  /** Throw on construction / first call? Simulates init failure. */
  throwOnFirstCall?: boolean;
}

/**
 * Deterministic engine for tests. Produces a Float32Array whose length is
 * `text.length * 100` so tests can assert PCM payloads cheaply.
 */
export class FakeTtsEngine implements TtsEngine {
  public calls: string[] = [];
  private firstCallHappened = false;
  constructor(private opts: FakeTtsEngineOptions = {}) {}

  async synthesize(text: string, signal?: AbortSignal): Promise<TtsResult> {
    if (this.opts.throwOnFirstCall && !this.firstCallHappened) {
      this.firstCallHappened = true;
      throw new Error('fake init failure');
    }
    this.firstCallHappened = true;
    this.calls.push(text);
    if (this.opts.throwOnSynthesize) throw new Error('fake synth failure');
    if (this.opts.delayMs && this.opts.delayMs > 0) {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, this.opts.delayMs);
        signal?.addEventListener('abort', () => {
          clearTimeout(timer);
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });
    }
    if (signal?.aborted) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }
    return {
      samples: new Float32Array(text.length * 100),
      sampleRate: this.opts.sampleRate ?? 22050,
    };
  }
}
```

- [ ] **Step 2.3: Verify typecheck**

Run: `pnpm typecheck`
Expected: PASS.

- [ ] **Step 2.4: Commit**

```bash
git add src/main/tts/engine.ts src/main/tts/fake-engine.ts
git commit -m "feat(tts): add TtsEngine port and FakeTtsEngine for tests"
```

---

## Task 3: `TtsService` — happy-path queue & worker (TDD)

**Files:**
- Create: `src/main/tts/service.test.ts`
- Create: `src/main/tts/service.ts`

### Steps

- [ ] **Step 3.1: Write the failing test**

Create `src/main/tts/service.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';
import { TtsService } from './service';
import { FakeTtsEngine } from './fake-engine';

function makeSends() {
  const narration: Array<{ channel: string; payload: any }> = [];
  const controller: Array<{ channel: string; payload: any }> = [];
  return {
    narration,
    controller,
    sendToNarration: (channel: string, payload: unknown) =>
      narration.push({ channel, payload: payload as any }),
    sendToController: (channel: string, payload: unknown) =>
      controller.push({ channel, payload: payload as any }),
  };
}

async function flush(ms = 5) {
  await new Promise(r => setTimeout(r, ms));
}

describe('TtsService — happy path', () => {
  it('serializes synthesis and emits NarrationAudio:play in order', async () => {
    const engine = new FakeTtsEngine({ delayMs: 10 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });

    svc.speak(1, 'hello');
    svc.speak(2, 'world');
    svc.speak(3, 'again');

    await flush(60);

    const playEvents = sends.narration.filter(e => e.payload?.kind === 'play');
    expect(playEvents.map(e => e.payload.id)).toEqual([1, 2, 3]);
    expect(engine.calls).toEqual(['hello', 'world', 'again']);
  });

  it('drops the oldest pending utterance when queue exceeds 8', async () => {
    const engine = new FakeTtsEngine({ delayMs: 50 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    for (let i = 1; i <= 10; i++) svc.speak(i, `utt-${i}`);

    // give the worker enough time to drain
    await flush(700);

    const ids = sends.narration
      .filter(e => e.payload?.kind === 'play')
      .map(e => e.payload.id);

    // 1 is in-flight, then 9 pending must overflow → 2 oldest pending dropped (2,3)
    // remaining queued: 1, 4, 5, 6, 7, 8, 9, 10
    expect(ids).toEqual([1, 4, 5, 6, 7, 8, 9, 10]);
  });
});
```

- [ ] **Step 3.2: Run the test to verify it fails**

Run: `pnpm test --run src/main/tts/service.test.ts`
Expected: FAIL with "Cannot find module './service'".

- [ ] **Step 3.3: Implement `TtsService` (happy-path slice only)**

Create `src/main/tts/service.ts`:

```ts
import type { TtsEngine, TtsResult } from './engine';

const QUEUE_MAX = 8;

interface QueueItem {
  id: number;
  text: string;
}

export interface TtsServiceOptions {
  engine: TtsEngine;
  sendToNarration: (channel: string, payload: unknown) => void;
  sendToController: (channel: string, payload: unknown) => void;
  channelNarrationAudio?: string;
  channelSystemEvent?: string;
}

export class TtsService {
  private queue: QueueItem[] = [];
  private workerRunning = false;
  private engine: TtsEngine;
  private sendToNarration: TtsServiceOptions['sendToNarration'];
  private sendToController: TtsServiceOptions['sendToController'];
  private channelAudio: string;
  private channelSystemEvent: string;

  constructor(opts: TtsServiceOptions) {
    this.engine = opts.engine;
    this.sendToNarration = opts.sendToNarration;
    this.sendToController = opts.sendToController;
    this.channelAudio = opts.channelNarrationAudio ?? 'narration:audio';
    this.channelSystemEvent = opts.channelSystemEvent ?? 'controller:system-event';
  }

  speak(id: number, text: string): void {
    if (this.queue.length >= QUEUE_MAX) {
      // drop oldest pending (queue[0] is next to be picked up; worker holds the in-flight)
      const dropped = this.queue.shift();
      this.sendToController(this.channelSystemEvent, {
        text: `tts: dropped utterance ${dropped?.id} (queue full)`,
        level: 'tool',
      });
    }
    this.queue.push({ id, text });
    this.kickWorker();
  }

  private kickWorker(): void {
    if (this.workerRunning) return;
    this.workerRunning = true;
    void this.drain();
  }

  private async drain(): Promise<void> {
    try {
      while (this.queue.length > 0) {
        const item = this.queue.shift()!;
        let result: TtsResult;
        try {
          result = await this.engine.synthesize(item.text);
        } catch (err) {
          this.sendToController(this.channelSystemEvent, {
            text: `tts: synth error for ${item.id}: ${(err as Error).message}`,
            level: 'tool',
          });
          continue;
        }
        this.sendToNarration(this.channelAudio, {
          kind: 'play',
          id: item.id,
          samples: result.samples,
          sampleRate: result.sampleRate,
        });
      }
    } finally {
      this.workerRunning = false;
    }
  }
}
```

- [ ] **Step 3.4: Run the test to verify it passes**

Run: `pnpm test --run src/main/tts/service.test.ts`
Expected: PASS (both cases).

- [ ] **Step 3.5: Commit**

```bash
git add src/main/tts/service.ts src/main/tts/service.test.ts
git commit -m "feat(tts): TtsService with single-worker queue and overflow policy"
```

---

## Task 4: `TtsService` — pause / resume / stop (TDD)

**Files:**
- Modify: `src/main/tts/service.test.ts`
- Modify: `src/main/tts/service.ts`

### Steps

- [ ] **Step 4.1: Append failing tests**

Append to `src/main/tts/service.test.ts`:

```ts
describe('TtsService — pause / resume / stop', () => {
  it('pause aborts in-flight synth and freezes the queue', async () => {
    const engine = new FakeTtsEngine({ delayMs: 80 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    svc.speak(1, 'one');
    svc.speak(2, 'two');
    await flush(20);
    svc.pause();
    await flush(120);

    const playEvents = sends.narration.filter(e => e.payload?.kind === 'play');
    expect(playEvents).toHaveLength(0);
    const pauseEvents = sends.narration.filter(e => e.payload?.kind === 'pause');
    expect(pauseEvents).toHaveLength(1);
  });

  it('resume drains the pending queue, skipping the cut-off in-flight item', async () => {
    const engine = new FakeTtsEngine({ delayMs: 30 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    svc.speak(1, 'one');
    svc.speak(2, 'two');
    await flush(5);          // worker has picked up 1, still synthesizing
    svc.pause();
    await flush(40);
    svc.resume();
    await flush(80);

    const ids = sends.narration
      .filter(e => e.payload?.kind === 'play')
      .map(e => e.payload.id);
    expect(ids).toEqual([2]); // 1 was cut off and is NOT replayed
    const resumeEvents = sends.narration.filter(e => e.payload?.kind === 'resume');
    expect(resumeEvents).toHaveLength(1);
  });

  it('stop aborts in-flight and flushes the queue', async () => {
    const engine = new FakeTtsEngine({ delayMs: 50 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    svc.speak(1, 'a');
    svc.speak(2, 'b');
    svc.speak(3, 'c');
    await flush(10);
    svc.stop();
    await flush(120);

    const playEvents = sends.narration.filter(e => e.payload?.kind === 'play');
    expect(playEvents).toHaveLength(0);
    const stopEvents = sends.narration.filter(e => e.payload?.kind === 'stop');
    expect(stopEvents).toHaveLength(1);
  });

  it('pause-during-synth holds the resolved PCM and emits it on resume', async () => {
    const engine = new FakeTtsEngine({ delayMs: 20 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
      holdOnPauseRace: true, // see implementation
    } as any);
    svc.speak(1, 'one');
    // pause just before synth resolves, after engine call started
    setTimeout(() => svc.pause(), 18);
    await flush(40);

    let playEvents = sends.narration.filter(e => e.payload?.kind === 'play');
    expect(playEvents).toHaveLength(0); // held

    svc.resume();
    await flush(20);

    playEvents = sends.narration.filter(e => e.payload?.kind === 'play');
    expect(playEvents.map(e => e.payload.id)).toEqual([1]); // emitted on resume
  });
});
```

- [ ] **Step 4.2: Run tests to verify they fail**

Run: `pnpm test --run src/main/tts/service.test.ts`
Expected: FAIL (no `pause`/`resume`/`stop` on `TtsService`).

- [ ] **Step 4.3: Replace `TtsService` with pause/resume/stop support**

Replace the contents of `src/main/tts/service.ts` with:

```ts
import type { TtsEngine, TtsResult } from './engine';

const QUEUE_MAX = 8;

interface QueueItem {
  id: number;
  text: string;
}

type State = 'running' | 'paused' | 'stopped';

export interface TtsServiceOptions {
  engine: TtsEngine;
  sendToNarration: (channel: string, payload: unknown) => void;
  sendToController: (channel: string, payload: unknown) => void;
  channelNarrationAudio?: string;
  channelSystemEvent?: string;
  /**
   * If true, when `pause()` is called while a synth is in-flight AND it
   * later resolves successfully, the PCM is held and emitted on `resume()`
   * instead of being dropped. Default false (in-flight is aborted).
   */
  holdOnPauseRace?: boolean;
}

export class TtsService {
  private queue: QueueItem[] = [];
  private workerRunning = false;
  private state: State = 'running';
  private inFlightController: AbortController | null = null;
  private inFlightItem: QueueItem | null = null;
  private heldPcm: { id: number; result: TtsResult } | null = null;
  private engine: TtsEngine;
  private sendToNarration: TtsServiceOptions['sendToNarration'];
  private sendToController: TtsServiceOptions['sendToController'];
  private channelAudio: string;
  private channelSystemEvent: string;
  private holdOnPauseRace: boolean;

  constructor(opts: TtsServiceOptions) {
    this.engine = opts.engine;
    this.sendToNarration = opts.sendToNarration;
    this.sendToController = opts.sendToController;
    this.channelAudio = opts.channelNarrationAudio ?? 'narration:audio';
    this.channelSystemEvent = opts.channelSystemEvent ?? 'controller:system-event';
    this.holdOnPauseRace = opts.holdOnPauseRace ?? false;
  }

  speak(id: number, text: string): void {
    if (this.state === 'stopped') return;
    if (this.queue.length >= QUEUE_MAX) {
      const dropped = this.queue.shift();
      this.sendToController(this.channelSystemEvent, {
        text: `tts: dropped utterance ${dropped?.id} (queue full)`,
        level: 'tool',
      });
    }
    this.queue.push({ id, text });
    this.kickWorker();
  }

  pause(): void {
    if (this.state !== 'running') return;
    this.state = 'paused';
    if (this.inFlightController) this.inFlightController.abort();
    this.sendToNarration(this.channelAudio, { kind: 'pause' });
  }

  resume(): void {
    if (this.state !== 'paused') return;
    this.state = 'running';
    this.sendToNarration(this.channelAudio, { kind: 'resume' });
    if (this.heldPcm) {
      const { id, result } = this.heldPcm;
      this.heldPcm = null;
      this.sendToNarration(this.channelAudio, {
        kind: 'play', id, samples: result.samples, sampleRate: result.sampleRate,
      });
    }
    this.kickWorker();
  }

  stop(): void {
    this.state = 'stopped';
    if (this.inFlightController) this.inFlightController.abort();
    this.queue = [];
    this.heldPcm = null;
    this.sendToNarration(this.channelAudio, { kind: 'stop' });
  }

  private kickWorker(): void {
    if (this.workerRunning) return;
    if (this.state !== 'running') return;
    this.workerRunning = true;
    void this.drain();
  }

  private async drain(): Promise<void> {
    try {
      while (this.state === 'running' && this.queue.length > 0) {
        const item = this.queue.shift()!;
        this.inFlightItem = item;
        const ac = new AbortController();
        this.inFlightController = ac;
        let result: TtsResult | null = null;
        try {
          result = await this.engine.synthesize(item.text, ac.signal);
        } catch (err) {
          const aborted = (err as Error)?.name === 'AbortError' || ac.signal.aborted;
          if (!aborted) {
            this.sendToController(this.channelSystemEvent, {
              text: `tts: synth error for ${item.id}: ${(err as Error).message}`,
              level: 'tool',
            });
          }
          this.inFlightController = null;
          this.inFlightItem = null;
          continue;
        }
        this.inFlightController = null;
        this.inFlightItem = null;

        if (this.state === 'paused') {
          if (this.holdOnPauseRace) {
            this.heldPcm = { id: item.id, result };
          }
          break;
        }
        if (this.state === 'stopped') break;

        this.sendToNarration(this.channelAudio, {
          kind: 'play',
          id: item.id,
          samples: result.samples,
          sampleRate: result.sampleRate,
        });
      }
    } finally {
      this.workerRunning = false;
    }
  }
}
```

- [ ] **Step 4.4: Run all service tests**

Run: `pnpm test --run src/main/tts/service.test.ts`
Expected: PASS (six cases total: ordering, overflow, pause-aborts, resume-skips-cut, stop-flushes, pause-race-holds).

- [ ] **Step 4.5: Commit**

```bash
git add src/main/tts/service.ts src/main/tts/service.test.ts
git commit -m "feat(tts): pause/resume/stop semantics and pause-during-synth hold"
```

---

## Task 5: `TtsService` — disabled state (engine missing/broken)

**Files:**
- Modify: `src/main/tts/service.test.ts`
- Modify: `src/main/tts/service.ts`

### Steps

- [ ] **Step 5.1: Append failing test**

Append to `src/main/tts/service.test.ts`:

```ts
describe('TtsService — disabled state', () => {
  it('disables itself when engine throws on first call and emits one warn', async () => {
    const engine = new FakeTtsEngine({ throwOnFirstCall: true });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });

    svc.speak(1, 'hi');
    svc.speak(2, 'there');
    await flush(20);

    // first call failed → disabled. Second speak() is a no-op.
    const playEvents = sends.narration.filter(e => e.payload?.kind === 'play');
    expect(playEvents).toHaveLength(0);
    const warns = sends.controller.filter(
      e => typeof e.payload?.text === 'string' && e.payload.text.includes('TTS disabled'),
    );
    expect(warns).toHaveLength(1);
    expect(engine.calls.length).toBeLessThanOrEqual(1);
  });

  it('disable() programmatic call silences subsequent speak()', async () => {
    const engine = new FakeTtsEngine({ delayMs: 5 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    svc.disable('test');
    svc.speak(1, 'hi');
    await flush(20);
    const playEvents = sends.narration.filter(e => e.payload?.kind === 'play');
    expect(playEvents).toHaveLength(0);
    expect(engine.calls).toHaveLength(0);
  });
});
```

- [ ] **Step 5.2: Run to verify failure**

Run: `pnpm test --run src/main/tts/service.test.ts`
Expected: FAIL (`disable` not defined, no automatic disabling).

- [ ] **Step 5.3: Add `disable` and auto-disable on first-call failure**

In `src/main/tts/service.ts`:

(a) Add a private field at the top of the class:

```ts
  private disabled = false;
  private firstCallSucceeded = false;
```

(b) Add a public method:

```ts
  disable(reason: string): void {
    if (this.disabled) return;
    this.disabled = true;
    this.queue = [];
    this.heldPcm = null;
    if (this.inFlightController) this.inFlightController.abort();
    this.sendToController(this.channelSystemEvent, {
      text: `TTS disabled: ${reason}`,
      level: 'tool',
    });
  }
```

(c) In `speak()`, return early when disabled:

```ts
  speak(id: number, text: string): void {
    if (this.disabled) return;
    if (this.state === 'stopped') return;
    // ... rest unchanged
  }
```

(d) In `drain()`, on synth error, if `!this.firstCallSucceeded` then auto-disable. Update the catch block:

```ts
        } catch (err) {
          const aborted = (err as Error)?.name === 'AbortError' || ac.signal.aborted;
          if (aborted) {
            this.inFlightController = null;
            this.inFlightItem = null;
            continue;
          }
          if (!this.firstCallSucceeded) {
            this.inFlightController = null;
            this.inFlightItem = null;
            this.disable((err as Error).message || 'engine init failure');
            return;
          }
          this.sendToController(this.channelSystemEvent, {
            text: `tts: synth error for ${item.id}: ${(err as Error).message}`,
            level: 'tool',
          });
          this.inFlightController = null;
          this.inFlightItem = null;
          continue;
        }
```

(e) Mark first call success right after `await this.engine.synthesize(...)` resolves:

```ts
        result = await this.engine.synthesize(item.text, ac.signal);
        this.firstCallSucceeded = true;
```

(f) `kickWorker` short-circuits when disabled:

```ts
  private kickWorker(): void {
    if (this.disabled) return;
    if (this.workerRunning) return;
    if (this.state !== 'running') return;
    this.workerRunning = true;
    void this.drain();
  }
```

- [ ] **Step 5.4: Run all service tests**

Run: `pnpm test --run src/main/tts/service.test.ts`
Expected: PASS (all 8 cases).

- [ ] **Step 5.5: Commit**

```bash
git add src/main/tts/service.ts src/main/tts/service.test.ts
git commit -m "feat(tts): auto-disable on first-call failure and explicit disable()"
```

---

## Task 6: Install `sherpa-onnx-node` and write `SherpaTtsEngine` (TDD)

**Files:**
- Modify: `package.json`
- Create: `src/main/tts/sherpa-engine.test.ts`
- Create: `src/main/tts/sherpa-engine.ts`

### Steps

- [ ] **Step 6.1: Install dependency**

Run: `pnpm add sherpa-onnx-node`
Expected: dependency added; lockfile updated; prebuilt native module fetched for darwin-arm64.

(If install fails for arm64, document the issue in the PR and pin to a known-good version such as `1.10.x` per the npm page.)

- [ ] **Step 6.2: Write the failing test (with mocked sherpa)**

Create `src/main/tts/sherpa-engine.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';

const generateMock = vi.fn();
const createOfflineTtsMock = vi.fn();

vi.mock('sherpa-onnx-node', () => ({
  default: {
    OfflineTts: vi.fn().mockImplementation(() => ({
      generate: generateMock,
      sampleRate: 22050,
    })),
  },
  OfflineTts: vi.fn().mockImplementation(() => ({
    generate: generateMock,
    sampleRate: 22050,
  })),
}));

beforeEach(() => {
  generateMock.mockReset();
  createOfflineTtsMock.mockReset();
});

import { SherpaTtsEngine } from './sherpa-engine';

const VOICE_DIR = '/tmp/fake-voice';

describe('SherpaTtsEngine', () => {
  it('maps sherpa output to TtsResult and lazily constructs the TTS instance', async () => {
    generateMock.mockReturnValue({
      samples: new Float32Array([0.1, 0.2, 0.3]),
      sampleRate: 22050,
    });
    const engine = new SherpaTtsEngine({ voiceDir: VOICE_DIR, fsExists: () => true });

    const r1 = await engine.synthesize('hello');
    const r2 = await engine.synthesize('world');

    expect(r1.samples).toEqual(new Float32Array([0.1, 0.2, 0.3]));
    expect(r1.sampleRate).toBe(22050);
    expect(r2.samples).toEqual(new Float32Array([0.1, 0.2, 0.3]));
    expect(generateMock).toHaveBeenCalledTimes(2);
  });

  it('rejects with AbortError when the signal is pre-aborted', async () => {
    generateMock.mockReturnValue({ samples: new Float32Array(0), sampleRate: 22050 });
    const engine = new SherpaTtsEngine({ voiceDir: VOICE_DIR, fsExists: () => true });
    const ac = new AbortController();
    ac.abort();
    await expect(engine.synthesize('x', ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(generateMock).not.toHaveBeenCalled();
  });

  it('throws a descriptive error when voice files are missing', async () => {
    const engine = new SherpaTtsEngine({ voiceDir: VOICE_DIR, fsExists: () => false });
    await expect(engine.synthesize('x')).rejects.toThrow(/TTS voice not found/);
  });
});
```

- [ ] **Step 6.3: Run to verify failure**

Run: `pnpm test --run src/main/tts/sherpa-engine.test.ts`
Expected: FAIL with "Cannot find module './sherpa-engine'".

- [ ] **Step 6.4: Implement `SherpaTtsEngine`**

Create `src/main/tts/sherpa-engine.ts`:

```ts
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { TtsEngine, TtsResult } from './engine';

export interface SherpaTtsEngineOptions {
  /** Directory containing model.onnx, tokens.txt, config.json. */
  voiceDir: string;
  /** Speech rate (sherpa convention: >1 faster, <1 slower). Default 1.0. */
  speed?: number;
  /** Injection seam for tests. */
  fsExists?: (path: string) => boolean;
}

interface OfflineTtsLike {
  generate(text: string, sid?: number, speed?: number): { samples: Float32Array; sampleRate: number };
  sampleRate: number;
}

export class SherpaTtsEngine implements TtsEngine {
  private tts: OfflineTtsLike | null = null;
  private initError: Error | null = null;
  private opts: Required<Pick<SherpaTtsEngineOptions, 'voiceDir' | 'speed'>> &
    Pick<SherpaTtsEngineOptions, 'fsExists'>;

  constructor(opts: SherpaTtsEngineOptions) {
    this.opts = {
      voiceDir: opts.voiceDir,
      speed: opts.speed ?? 1.0,
      fsExists: opts.fsExists ?? existsSync,
    };
  }

  async synthesize(text: string, signal?: AbortSignal): Promise<TtsResult> {
    if (signal?.aborted) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }
    if (!this.tts && !this.initError) {
      try {
        this.tts = await this.initTts();
      } catch (err) {
        this.initError = err as Error;
      }
    }
    if (this.initError) throw this.initError;

    const out = this.tts!.generate(text, 0, this.opts.speed);
    return { samples: out.samples, sampleRate: out.sampleRate ?? this.tts!.sampleRate };
  }

  private async initTts(): Promise<OfflineTtsLike> {
    const model = join(this.opts.voiceDir, 'model.onnx');
    const tokens = join(this.opts.voiceDir, 'tokens.txt');
    const config = join(this.opts.voiceDir, 'config.json');
    const exists = this.opts.fsExists ?? existsSync;
    if (!exists(model) || !exists(tokens) || !exists(config)) {
      throw new Error(
        `TTS voice not found at ${this.opts.voiceDir}. Run: pnpm setup-voice`,
      );
    }
    const sherpa = (await import('sherpa-onnx-node')) as any;
    const Ctor = sherpa.OfflineTts ?? sherpa.default?.OfflineTts;
    if (!Ctor) throw new Error('sherpa-onnx-node: OfflineTts constructor not found');
    return new Ctor({
      model: {
        vits: { model, tokens, dataDir: this.opts.voiceDir },
        debug: false,
        provider: 'cpu',
      },
      maxNumSentences: 1,
    });
  }
}
```

- [ ] **Step 6.5: Run tests to verify pass**

Run: `pnpm test --run src/main/tts/sherpa-engine.test.ts`
Expected: PASS (3 cases).

- [ ] **Step 6.6: Commit**

```bash
git add package.json pnpm-lock.yaml src/main/tts/sherpa-engine.ts src/main/tts/sherpa-engine.test.ts
git commit -m "feat(tts): SherpaTtsEngine adapter wrapping sherpa-onnx-node"
```

---

## Task 7: `pnpm setup-voice` script + .gitignore + LICENSE.txt

**Files:**
- Create: `scripts/fetch-voice.ts`
- Create: `resources/voices/.gitkeep`
- Create: `resources/voices/LICENSE.txt`
- Modify: `package.json`
- Modify: `.gitignore`

### Steps

- [ ] **Step 7.1: Create the script**

Create `scripts/fetch-voice.ts`:

```ts
#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { mkdirSync, createWriteStream, existsSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Piper Amy medium — official Piper voices repo on HuggingFace.
// SHAs are not enforced strictly (HF mirrors are stable) — file presence + size is the gate.
const BASE = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/amy/medium';

interface Asset {
  url: string;
  filename: string;
  minBytes: number;
}

const ASSETS: Asset[] = [
  { url: `${BASE}/en_US-amy-medium.onnx`,      filename: 'model.onnx',  minBytes: 40 * 1024 * 1024 },
  { url: `${BASE}/en_US-amy-medium.onnx.json`, filename: 'config.json', minBytes: 1024 },
  // tokens.txt is shipped via the .onnx.json — sherpa derives it; we still pull a copy for VITS-format compatibility.
  // If the maintained voice doesn't expose tokens.txt directly, derive it from config.json at install time below.
];

const DEST = join(__dirname, '..', 'resources', 'voices', 'en_US-amy-medium');

async function fetchTo(url: string, outPath: string): Promise<void> {
  process.stdout.write(`fetching ${url} → ${outPath}\n`);
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${url}`);
  const body = Readable.fromWeb(res.body as any);
  mkdirSync(dirname(outPath), { recursive: true });
  await pipeline(body, createWriteStream(outPath));
}

function isOk(outPath: string, minBytes: number): boolean {
  if (!existsSync(outPath)) return false;
  return statSync(outPath).size >= minBytes;
}

async function deriveTokens(configPath: string, tokensPath: string): Promise<void> {
  // Piper config.json includes a phoneme_id_map; sherpa-onnx-node expects a `tokens.txt`
  // with `<token>\t<id>` lines, one per line. Derive once at install time.
  const cfg = JSON.parse(readFileSync(configPath, 'utf8'));
  const map: Record<string, number[] | number> = cfg.phoneme_id_map ?? {};
  const lines: string[] = [];
  for (const [tok, idOrIds] of Object.entries(map)) {
    const id = Array.isArray(idOrIds) ? idOrIds[0] : idOrIds;
    lines.push(`${tok} ${id}`);
  }
  if (lines.length === 0) {
    throw new Error('config.json missing phoneme_id_map — cannot derive tokens.txt');
  }
  mkdirSync(dirname(tokensPath), { recursive: true });
  await pipeline(Readable.from([lines.join('\n') + '\n']), createWriteStream(tokensPath));
  process.stdout.write(`derived tokens.txt → ${tokensPath}\n`);
}

async function main(): Promise<void> {
  for (const a of ASSETS) {
    const out = join(DEST, a.filename);
    if (isOk(out, a.minBytes)) {
      process.stdout.write(`skip (already present): ${a.filename}\n`);
      continue;
    }
    await fetchTo(a.url, out);
    if (!isOk(out, a.minBytes)) throw new Error(`downloaded ${a.filename} too small`);
  }
  const tokensPath = join(DEST, 'tokens.txt');
  if (!existsSync(tokensPath)) {
    await deriveTokens(join(DEST, 'config.json'), tokensPath);
  } else {
    process.stdout.write(`skip (already present): tokens.txt\n`);
  }
  process.stdout.write('✓ voice ready\n');
}

main().catch(err => {
  process.stderr.write(`✗ setup-voice failed: ${err.message}\n`);
  process.exit(1);
});
```

- [ ] **Step 7.2: Wire `pnpm setup-voice`**

In `package.json` `scripts`, add:

```json
    "setup-voice": "tsx scripts/fetch-voice.ts"
```

If `tsx` is not already a devDep, add it:

```bash
pnpm add -D tsx
```

- [ ] **Step 7.3: Gitignore + placeholders**

In `.gitignore` (create or append):

```
resources/voices/**
!resources/voices/.gitkeep
!resources/voices/LICENSE.txt
```

Create `resources/voices/.gitkeep`:

```
```

Create `resources/voices/LICENSE.txt`:

```
Piper voice "en_US-amy-medium" is licensed CC-BY 4.0.
Source: https://huggingface.co/rhasspy/piper-voices

When redistributing or demonstrating with this voice, attribute the
Piper project (rhasspy/piper) and the upstream voice authors per
https://creativecommons.org/licenses/by/4.0/.
```

- [ ] **Step 7.4: Run the script (smoke)**

Run: `pnpm setup-voice`
Expected: downloads three files into `resources/voices/en_US-amy-medium/`; prints `✓ voice ready`.
On failure (network, HF rate-limit), retry once. If the URL has changed, update `BASE` and `ASSETS` to the current Piper voices path on HF.

- [ ] **Step 7.5: Commit**

```bash
git add scripts/fetch-voice.ts package.json pnpm-lock.yaml .gitignore resources/voices/.gitkeep resources/voices/LICENSE.txt
git commit -m "feat(tts): pnpm setup-voice script and voice resources scaffolding"
```

---

## Task 8: `AudioQueue` renderer player (TDD)

**Files:**
- Create: `src/renderer/narration/audio-queue.test.ts`
- Create: `src/renderer/narration/audio-queue.ts`

### Steps

- [ ] **Step 8.1: Write failing test (logic-only, no real Web Audio)**

Create `src/renderer/narration/audio-queue.test.ts`:

```ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AudioQueue } from './audio-queue';

interface FakeSource {
  buffer: any;
  onended: (() => void) | null;
  started: boolean;
  stopped: boolean;
  start: () => void;
  stop: () => void;
  connect: (_: any) => void;
  disconnect: () => void;
  finish: () => void;
}

function makeFakeContext() {
  const sources: FakeSource[] = [];
  const ctx = {
    state: 'running' as 'running' | 'suspended' | 'closed',
    destination: {},
    sampleRate: 22050,
    createBuffer: (channels: number, length: number, sr: number) => ({
      length, sampleRate: sr, numberOfChannels: channels,
      getChannelData: () => new Float32Array(length),
      copyToChannel: (_: Float32Array, _ch: number) => {},
    }),
    createBufferSource: () => {
      const src: FakeSource = {
        buffer: null,
        onended: null,
        started: false,
        stopped: false,
        start: () => { src.started = true; },
        stop: () => { src.stopped = true; },
        connect: () => {},
        disconnect: () => {},
        finish: () => { src.onended?.(); },
      };
      sources.push(src);
      return src;
    },
    resume: vi.fn(async () => { ctx.state = 'running'; }),
    suspend: vi.fn(async () => { ctx.state = 'suspended'; }),
  };
  return { ctx, sources };
}

let env: ReturnType<typeof makeFakeContext>;
beforeEach(() => { env = makeFakeContext(); });

describe('AudioQueue', () => {
  it('plays enqueued buffers serially in order', () => {
    const q = new AudioQueue(env.ctx as any);
    q.enqueue({ id: 1, samples: new Float32Array(100), sampleRate: 22050 });
    q.enqueue({ id: 2, samples: new Float32Array(100), sampleRate: 22050 });
    q.enqueue({ id: 3, samples: new Float32Array(100), sampleRate: 22050 });

    // first started immediately, others wait
    expect(env.sources[0]!.started).toBe(true);
    expect(env.sources[1]).toBeUndefined();

    env.sources[0]!.finish();
    expect(env.sources[1]!.started).toBe(true);
    env.sources[1]!.finish();
    expect(env.sources[2]!.started).toBe(true);
  });

  it('pause stops the current source and skips it on resume', () => {
    const q = new AudioQueue(env.ctx as any);
    q.enqueue({ id: 1, samples: new Float32Array(100), sampleRate: 22050 });
    q.enqueue({ id: 2, samples: new Float32Array(100), sampleRate: 22050 });

    expect(env.sources[0]!.started).toBe(true);
    q.pause();
    expect(env.sources[0]!.stopped).toBe(true);

    q.resume();
    // next source (id 2) starts; the cut-off one is not restarted
    expect(env.sources[1]!.started).toBe(true);
    expect(env.sources.length).toBe(2);
  });

  it('clear empties pending queue and stops current', () => {
    const q = new AudioQueue(env.ctx as any);
    q.enqueue({ id: 1, samples: new Float32Array(100), sampleRate: 22050 });
    q.enqueue({ id: 2, samples: new Float32Array(100), sampleRate: 22050 });
    q.clear();
    expect(env.sources[0]!.stopped).toBe(true);
    // finishing the stopped source must not advance to a new source
    env.sources[0]!.finish();
    expect(env.sources.length).toBe(1);
  });
});
```

- [ ] **Step 8.2: Run to verify failure**

Run: `pnpm test --run src/renderer/narration/audio-queue.test.ts`
Expected: FAIL with "Cannot find module './audio-queue'".

- [ ] **Step 8.3: Implement `AudioQueue`**

Create `src/renderer/narration/audio-queue.ts`:

```ts
export interface AudioQueueItem {
  id: number;
  samples: Float32Array;
  sampleRate: number;
}

interface ContextLike {
  state: AudioContextState;
  destination: AudioNode;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer;
  createBufferSource(): AudioBufferSourceNode;
  resume(): Promise<void>;
}

export class AudioQueue {
  private pending: AudioQueueItem[] = [];
  private currentSource: AudioBufferSourceNode | null = null;
  private playing = false;
  private paused = false;

  constructor(private ctx: ContextLike) {}

  enqueue(item: AudioQueueItem): void {
    this.pending.push(item);
    if (!this.paused) this.advance();
  }

  pause(): void {
    this.paused = true;
    this.stopCurrent();
  }

  resume(): void {
    this.paused = false;
    void this.ctx.resume?.();
    this.advance();
  }

  clear(): void {
    this.pending = [];
    this.stopCurrent();
  }

  private stopCurrent(): void {
    if (!this.currentSource) return;
    try {
      this.currentSource.onended = null;
      this.currentSource.stop();
      this.currentSource.disconnect();
    } catch {
      // ignore if not started yet
    }
    this.currentSource = null;
    this.playing = false;
  }

  private advance(): void {
    if (this.playing) return;
    if (this.paused) return;
    const next = this.pending.shift();
    if (!next) return;

    if (this.ctx.state === 'suspended') void this.ctx.resume?.();

    const buffer = this.ctx.createBuffer(1, next.samples.length, next.sampleRate);
    // Some test stubs don't implement copyToChannel; fall back to getChannelData mutation.
    const anyBuf = buffer as unknown as {
      copyToChannel?: (data: Float32Array, ch: number) => void;
      getChannelData?: (ch: number) => Float32Array;
    };
    if (typeof anyBuf.copyToChannel === 'function') {
      anyBuf.copyToChannel(next.samples, 0);
    } else if (typeof anyBuf.getChannelData === 'function') {
      anyBuf.getChannelData(0).set(next.samples);
    }

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.ctx.destination);
    src.onended = () => {
      this.playing = false;
      this.currentSource = null;
      if (!this.paused) this.advance();
    };
    src.start();
    this.currentSource = src;
    this.playing = true;
  }
}
```

- [ ] **Step 8.4: Run tests to verify pass**

Run: `pnpm test --run src/renderer/narration/audio-queue.test.ts`
Expected: PASS (3 cases).

- [ ] **Step 8.5: Commit**

```bash
git add src/renderer/narration/audio-queue.ts src/renderer/narration/audio-queue.test.ts
git commit -m "feat(tts): renderer AudioQueue serial player"
```

---

## Task 9: Preload + renderer wiring for `NarrationAudio`

**Files:**
- Modify: `src/preload/narration.ts`
- Modify: `src/renderer/shared/ipc-bridge.ts`
- Modify: `src/renderer/narration/App.tsx`

### Steps

- [ ] **Step 9.1: Expose `onAudio` in the preload**

Replace `src/preload/narration.ts` with:

```ts
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import { CHANNELS, type NarrationAudioPayload } from '../shared/ipc-contracts';

type Unsubscribe = () => void;

contextBridge.exposeInMainWorld('narrationApi', {
  onNarrate: (cb: (text: string, verbatim: boolean) => void): Unsubscribe => {
    const handler = (_e: IpcRendererEvent, p: { text: string; verbatim: boolean }) =>
      cb(p.text, p.verbatim);
    ipcRenderer.on(CHANNELS.NarrationCaption, handler);
    return () => ipcRenderer.removeListener(CHANNELS.NarrationCaption, handler);
  },
  onAudio: (cb: (payload: NarrationAudioPayload) => void): Unsubscribe => {
    const handler = (_e: IpcRendererEvent, p: NarrationAudioPayload) => cb(p);
    ipcRenderer.on(CHANNELS.NarrationAudio, handler);
    return () => ipcRenderer.removeListener(CHANNELS.NarrationAudio, handler);
  },
});
```

- [ ] **Step 9.2: Extend `NarrationApi` in `ipc-bridge.ts`**

Open `src/renderer/shared/ipc-bridge.ts`. Find the existing `NarrationApi` / `getNarrationApi` (created in the narration-window-split work) and extend the type to include `onAudio`. Concretely, change the type and any default fallback to include:

```ts
import type { NarrationAudioPayload } from '../../shared/ipc-contracts';

export interface NarrationApi {
  onNarrate: (cb: (text: string, verbatim: boolean) => void) => () => void;
  onAudio: (cb: (payload: NarrationAudioPayload) => void) => () => void;
}

export function getNarrationApi(): NarrationApi {
  const api = (globalThis as any).narrationApi as NarrationApi | undefined;
  return (
    api ?? {
      onNarrate: () => () => {},
      onAudio: () => () => {},
    }
  );
}
```

(Replace the existing `getNarrationApi` body — keep the no-op fallback shape.)

- [ ] **Step 9.3: Mount `AudioQueue` in `App.tsx`**

In `src/renderer/narration/App.tsx`, replace the `useEffect` block with:

```tsx
import { AudioQueue } from './audio-queue';
import type { NarrationAudioPayload } from '../../shared/ipc-contracts';

// inside App():
  useEffect(() => {
    let counter = 0;
    const api = getNarrationApi();

    const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const queue = new AudioQueue(audioCtx);

    const offNarrate = api.onNarrate((text, verbatim) => {
      counter += 1;
      const next: Caption = { text, verbatim, id: counter };
      setCurrent(prev => {
        setPrevious(prev);
        window.setTimeout(() => {
          setPrevious(p => (p && p.id === prev?.id ? null : p));
        }, FADE_MS);
        return next;
      });
    });

    const offAudio = api.onAudio((payload: NarrationAudioPayload) => {
      switch (payload.kind) {
        case 'play':
          queue.enqueue({ id: payload.id, samples: payload.samples, sampleRate: payload.sampleRate });
          break;
        case 'pause':
          queue.pause();
          break;
        case 'resume':
          queue.resume();
          break;
        case 'stop':
          queue.clear();
          break;
      }
    });

    return () => { offNarrate(); offAudio(); void audioCtx.close(); };
  }, []);
```

- [ ] **Step 9.4: Typecheck**

Run: `pnpm typecheck`
Expected: PASS.

- [ ] **Step 9.5: Commit**

```bash
git add src/preload/narration.ts src/renderer/shared/ipc-bridge.ts src/renderer/narration/App.tsx
git commit -m "feat(tts): wire NarrationAudio preload and AudioQueue mount"
```

---

## Task 10: `ToolContext` extension and utterance-id counter

**Files:**
- Create: `src/main/tts/index.ts`
- Modify: `src/main/mcp/context.ts`

### Steps

- [ ] **Step 10.1: Create the factory + counter**

Create `src/main/tts/index.ts`:

```ts
import { SherpaTtsEngine } from './sherpa-engine';
import { TtsService } from './service';

export { SherpaTtsEngine } from './sherpa-engine';
export { TtsService } from './service';
export type { TtsEngine, TtsResult } from './engine';

let utteranceCounter = 0;

export function nextUtteranceId(): number {
  utteranceCounter += 1;
  return utteranceCounter;
}

export interface CreateTtsServiceOptions {
  voiceDir: string;
  disabled?: boolean;
  speed?: number;
  sendToNarration: (channel: string, payload: unknown) => void;
  sendToController: (channel: string, payload: unknown) => void;
}

export function createTtsService(opts: CreateTtsServiceOptions): TtsService {
  const engine = new SherpaTtsEngine({ voiceDir: opts.voiceDir, speed: opts.speed });
  const svc = new TtsService({
    engine,
    sendToNarration: opts.sendToNarration,
    sendToController: opts.sendToController,
    holdOnPauseRace: true,
  });
  if (opts.disabled) svc.disable('disabled via HUMANOIDE_TTS_DISABLED');
  return svc;
}
```

- [ ] **Step 10.2: Extend `ToolContext`**

In `src/main/mcp/context.ts`, add:

```ts
import type { TtsService } from '../tts';

export interface ToolContext {
  performer: Performer;
  stateMachine: DemoStateMachine;
  browser: BrowserController;
  terminal: TerminalController;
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

- [ ] **Step 10.3: Typecheck**

Run: `pnpm typecheck`
Expected: FAIL — `buildToolContext` in `src/main/index.ts` is missing the two new fields. Task 13 fixes the bootstrap. For now, satisfy the type by adding stubs in index.ts:

In `src/main/index.ts` `buildToolContext`, add temporary stubs (real wiring lands in Task 13):

```ts
function buildToolContext(): ToolContext {
  return {
    performer, stateMachine, browser, terminal,
    sendToController, sendToViewport, sendToNarration,
    switchSurface,
    CHANNELS, sleep,
    tts: ttsService,            // declared in Task 13
    nextUtteranceId,            // imported in Task 13
  };
}
```

Add corresponding imports and a placeholder `ttsService` at module scope to keep typecheck green:

```ts
import { createTtsService, nextUtteranceId, type TtsService } from './tts';
// ... near other top-level state:
let ttsService: TtsService = createTtsService({
  voiceDir: '/dev/null',                  // overridden in Task 13
  disabled: true,                         // start disabled until real wiring
  sendToNarration,
  sendToController,
});
```

Run: `pnpm typecheck`
Expected: PASS.

- [ ] **Step 10.4: Commit**

```bash
git add src/main/tts/index.ts src/main/mcp/context.ts src/main/index.ts
git commit -m "feat(tts): add tts + nextUtteranceId to ToolContext, factory wiring"
```

---

## Task 11: `narrate` MCP tool fires `tts.speak` (TDD)

**Files:**
- Create: `tests/narrate-tool-tts.test.ts`
- Modify: `src/main/mcp/tools/narrate.ts`

### Steps

- [ ] **Step 11.1: Write the failing integration test**

Create `tests/narrate-tool-tts.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';
import { narrateTools } from '../src/main/mcp/tools/narrate';
import type { ToolContext } from '../src/main/mcp/context';
import { CHANNELS } from '../src/shared/ipc-contracts';

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  const ttsSpeak = vi.fn();
  const sendToNarration = vi.fn();
  const sendToController = vi.fn();
  return {
    performer: {} as any,
    stateMachine: {} as any,
    browser: {} as any,
    terminal: {} as any,
    sendToController,
    sendToViewport: vi.fn(),
    sendToNarration,
    switchSurface: vi.fn(),
    CHANNELS: CHANNELS as unknown as Record<string, string>,
    sleep: () => Promise.resolve(),
    tts: { speak: ttsSpeak, pause: vi.fn(), resume: vi.fn(), stop: vi.fn(), disable: vi.fn() } as any,
    nextUtteranceId: (() => { let n = 0; return () => ++n; })(),
    ...overrides,
  };
}

describe('narrate tool — TTS integration', () => {
  it('narrate emits NarrationCaption and tts.speak with the same id', async () => {
    const ctx = makeCtx();
    const [narrate] = narrateTools(ctx);
    await narrate!.handler({ text: 'hello world' });

    expect(ctx.sendToNarration).toHaveBeenCalledWith(
      CHANNELS.NarrationCaption,
      { text: 'hello world', verbatim: false },
    );
    expect((ctx.tts.speak as any)).toHaveBeenCalledWith(1, 'hello world');
  });

  it('narrate_verbatim emits caption with verbatim=true and tts.speak', async () => {
    const ctx = makeCtx();
    const tools = narrateTools(ctx);
    const verbatim = tools.find(t => t.name === 'narrate_verbatim')!;
    await verbatim.handler({ text: 'scripted line' });

    expect(ctx.sendToNarration).toHaveBeenCalledWith(
      CHANNELS.NarrationCaption,
      { text: 'scripted line', verbatim: true },
    );
    expect((ctx.tts.speak as any)).toHaveBeenCalledWith(1, 'scripted line');
  });
});
```

- [ ] **Step 11.2: Run to verify failure**

Run: `pnpm test --run tests/narrate-tool-tts.test.ts`
Expected: FAIL (`tts.speak` not called from `narrate`).

- [ ] **Step 11.3: Modify `narrate.ts`**

Replace `src/main/mcp/tools/narrate.ts` with:

```ts
import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

function truncate(s: string, n = 80): string {
  return s.length > n ? s.slice(0, n) + '…' : s;
}

export function narrateTools(ctx: ToolContext): ToolDefinition[] {
  return [
    {
      name: 'narrate',
      description: 'Show a free-form narration caption on the Narration window and log it to chat.',
      inputSchema: z.object({ text: z.string().min(1) }),
      handler: async ({ text }) => {
        const id = ctx.nextUtteranceId();
        ctx.sendToNarration(ctx.CHANNELS['NarrationCaption']!, { text, verbatim: false });
        ctx.sendToController(ctx.CHANNELS['SystemEvent']!, { text: `narrate("${truncate(text)}")`, level: 'tool' });
        ctx.tts.speak(id, text);
        return { ok: true };
      },
    },
    {
      name: 'narrate_verbatim',
      description: 'Show a verbatim caption from a `say` block. Must be used in order for each `say` block.',
      inputSchema: z.object({ text: z.string().min(1) }),
      handler: async ({ text }) => {
        const id = ctx.nextUtteranceId();
        ctx.sendToNarration(ctx.CHANNELS['NarrationCaption']!, { text, verbatim: true });
        ctx.sendToController(ctx.CHANNELS['SystemEvent']!, { text: `narrate_verbatim("${truncate(text)}")`, level: 'tool' });
        ctx.tts.speak(id, text);
        return { ok: true };
      },
    },
  ];
}
```

- [ ] **Step 11.4: Run tests to verify pass**

Run: `pnpm test --run tests/narrate-tool-tts.test.ts`
Expected: PASS (2 cases).

- [ ] **Step 11.5: Commit**

```bash
git add tests/narrate-tool-tts.test.ts src/main/mcp/tools/narrate.ts
git commit -m "feat(tts): narrate and narrate_verbatim fire tts.speak with correlated id"
```

---

## Task 12: TTS fallback test — caption-only when TTS disabled

**Files:**
- Create: `tests/tts-fallback.test.ts`

### Steps

- [ ] **Step 12.1: Write the test**

Create `tests/tts-fallback.test.ts`:

```ts
import { describe, it, expect, vi } from 'vitest';
import { TtsService } from '../src/main/tts/service';
import { FakeTtsEngine } from '../src/main/tts/fake-engine';
import { narrateTools } from '../src/main/mcp/tools/narrate';
import { CHANNELS } from '../src/shared/ipc-contracts';

describe('TTS fallback — narrate still works when engine fails on init', () => {
  it('caption is sent, audio is not, and one warn appears', async () => {
    const sendToNarration = vi.fn();
    const sendToController = vi.fn();
    const svc = new TtsService({
      engine: new FakeTtsEngine({ throwOnFirstCall: true }),
      sendToNarration,
      sendToController,
    });
    let n = 0;
    const ctx: any = {
      sendToNarration,
      sendToController,
      sendToViewport: vi.fn(),
      switchSurface: vi.fn(),
      CHANNELS,
      sleep: () => Promise.resolve(),
      tts: svc,
      nextUtteranceId: () => ++n,
      performer: {}, stateMachine: {}, browser: {}, terminal: {},
    };
    const [narrate] = narrateTools(ctx);
    await narrate!.handler({ text: 'one' });
    await narrate!.handler({ text: 'two' });
    await new Promise(r => setTimeout(r, 20));

    const captionCalls = sendToNarration.mock.calls.filter(
      ([ch]) => ch === CHANNELS.NarrationCaption,
    );
    const audioCalls = sendToNarration.mock.calls.filter(
      ([ch]) => ch === CHANNELS.NarrationAudio,
    );
    expect(captionCalls).toHaveLength(2);
    expect(audioCalls).toHaveLength(0);

    const warns = sendToController.mock.calls.filter(
      ([_, p]: any[]) => typeof p?.text === 'string' && p.text.includes('TTS disabled'),
    );
    expect(warns).toHaveLength(1);
  });
});
```

- [ ] **Step 12.2: Run to verify pass**

Run: `pnpm test --run tests/tts-fallback.test.ts`
Expected: PASS.

- [ ] **Step 12.3: Commit**

```bash
git add tests/tts-fallback.test.ts
git commit -m "test(tts): caption-only fallback when engine init fails"
```

---

## Task 13: Main process bootstrap — real `TtsService`, state machine, warmup

**Files:**
- Modify: `src/main/index.ts`

### Steps

- [ ] **Step 13.1: Resolve voice directory at startup**

In `src/main/index.ts`, near the top (after imports), add:

```ts
import { app } from 'electron';
import { join } from 'node:path';

function resolveVoiceDir(): string {
  const fromEnv = process.env['HUMANOIDE_TTS_VOICE'];
  if (fromEnv) return fromEnv;
  if (app.isPackaged) {
    return join(process.resourcesPath, 'voices/en_US-amy-medium');
  }
  return join(app.getAppPath(), 'resources/voices/en_US-amy-medium');
}
```

- [ ] **Step 13.2: Replace the Task-10 placeholder `ttsService` with the real one**

Find the block from Task 10.3 and replace it with:

```ts
const ttsRate = Number(process.env['HUMANOIDE_TTS_RATE'] ?? '1.0');
const ttsDisabled = process.env['HUMANOIDE_TTS_DISABLED'] === '1';

let ttsService: TtsService = createTtsService({
  voiceDir: resolveVoiceDir(),
  disabled: ttsDisabled,
  speed: Number.isFinite(ttsRate) && ttsRate > 0 ? ttsRate : 1.0,
  sendToNarration,
  sendToController,
});
```

- [ ] **Step 13.3: Wire the state machine**

Locate `stateMachine.subscribe(snap => sendToController(CHANNELS.StateUpdate, snap));` and append a second observer right after it:

```ts
let lastTtsStatus: 'running' | 'paused' | 'stopped' | 'other' = 'other';
stateMachine.subscribe(snap => {
  if (snap.status === 'paused' && lastTtsStatus !== 'paused') {
    ttsService.pause();
    lastTtsStatus = 'paused';
  } else if (snap.status === 'running' && lastTtsStatus === 'paused') {
    ttsService.resume();
    lastTtsStatus = 'running';
  } else if (snap.status === 'stopped' || snap.status === 'done' || snap.status === 'errored') {
    ttsService.stop();
    lastTtsStatus = 'stopped';
  } else if (snap.status === 'running') {
    lastTtsStatus = 'running';
  }
});
```

- [ ] **Step 13.4: Warmup after the Narration window is ready**

Find `createNarrationWindow` (already exists from the narration-window-split work). After `loadRenderer(win, 'narration');`, add a `did-finish-load` hook:

```ts
  win.webContents.once('did-finish-load', () => {
    // Pre-warm Sherpa so the first real utterance isn't a 1-2s cold start.
    // Fire-and-forget; the PCM is discarded by the service (no caption was sent).
    setTimeout(() => {
      if (!ttsDisabled) {
        // Use a benign warmup utterance the user won't hear (no caption emitted).
        // We call the engine directly via the service's speak() path is too noisy;
        // instead, expose a warmup() escape hatch — see Step 13.5.
        ttsService.warmup?.();
      }
    }, 200);
  });
```

- [ ] **Step 13.5: Add `warmup()` to `TtsService`**

In `src/main/tts/service.ts`, add a public method (before the closing `}`):

```ts
  /**
   * Fire a tiny synthesis to pay the cold-start cost without emitting any
   * caption or audio. PCM is discarded. Safe to call multiple times.
   */
  warmup(): void {
    if (this.disabled) return;
    void this.engine.synthesize('hi').then(
      () => { this.firstCallSucceeded = true; },
      err => {
        if (!this.firstCallSucceeded) {
          this.disable((err as Error).message || 'engine init failure');
        }
      },
    );
  }
```

Run: `pnpm test --run src/main/tts/service.test.ts`
Expected: PASS (existing 8 cases; warmup not tested separately — it's an integration concern).

- [ ] **Step 13.6: Add `autoplayPolicy` to the Narration window**

In `createNarrationWindow`, in `webPreferences`, add:

```ts
      autoplayPolicy: 'no-user-gesture-required',
```

(Place alongside `sandbox: false`.)

- [ ] **Step 13.7: Typecheck + tests**

Run: `pnpm typecheck && pnpm test`
Expected: PASS across the board.

- [ ] **Step 13.8: Commit**

```bash
git add src/main/index.ts src/main/tts/service.ts
git commit -m "feat(tts): real TtsService bootstrap, state machine wiring, warmup, autoplay policy"
```

---

## Task 14: README updates

**Files:**
- Modify: `README.md`

### Steps

- [ ] **Step 14.1: Add the setup step**

In `README.md`, under `## Setup`, after `cp .env.example .env`, add:

```md
pnpm setup-voice    # downloads the default TTS voice (~60MB) to resources/voices/
```

- [ ] **Step 14.2: Document env flags**

In `## Run (dev)` "Optional environment flags" list, append:

```md
- `HUMANOIDE_TTS_DISABLED=1` — skip TTS init; narration is text-only (today's behavior).
- `HUMANOIDE_TTS_VOICE=/abs/path/to/voice-dir` — override the default Piper voice directory.
- `HUMANOIDE_TTS_RATE=1.1` — speech rate; `>1` faster, `<1` slower. Default `1.0`.
```

- [ ] **Step 14.3: Document Zoom sharing**

Add a new short section after `## Architecture in 30 seconds`:

```md
## Hearing the narration in Zoom / Meet / Teams

The Narration window plays TTS audio through your default system output. When
you screen-share the Narration window, enable **Share computer sound**
(Zoom: "Share Sound" checkbox in the share dialog; Meet/Teams: equivalent
"Share audio" toggle). Participants hear the narration as system audio in
parallel with your real microphone — no virtual audio device required.

If TTS fails to initialize (missing voice files, native module unavailable),
the demo runs identically to before: captions only, no audio. A one-time
warning appears in the Controller event log.
```

- [ ] **Step 14.4: Update the Scope section**

In `## Scope`, replace `Out of scope: voice (TTS/STT), ...` with:

```md
TTS (Piper-format VITS via sherpa-onnx-node) is in scope as of this iteration.
Still out of scope: STT/voice prompts, virtual mic routing, single-window
fallback, recording/replay, native Mac app control beyond browser/terminal,
code-signing, multi-demo concurrency.
```

- [ ] **Step 14.5: Commit**

```bash
git add README.md
git commit -m "docs(tts): setup, env flags, Zoom Share-Sound note, scope update"
```

---

## Task 15: Manual smoke checklist + final verify

**Files:** none new; this is a verification task.

### Steps

- [ ] **Step 15.1: Full test suite**

Run: `pnpm test`
Expected: PASS — all existing tests + the new TTS tests (~10 new across 5 files).

- [ ] **Step 15.2: Typecheck**

Run: `pnpm typecheck`
Expected: PASS.

- [ ] **Step 15.3: Build**

Run: `pnpm build`
Expected: PASS. Confirm `out/main/` contains the new `tts/*` modules.

- [ ] **Step 15.4: Run dev with autostart**

Ensure the voice was downloaded: `ls resources/voices/en_US-amy-medium/`. Expected: `model.onnx`, `tokens.txt`, `config.json`, `LICENSE.txt`.

Run: `HUMANOIDE_AUTOSTART=1 pnpm dev`
Expected: app launches, runbook autostarts, captions appear AND voice is audible through Mac speakers.

- [ ] **Step 15.5: Manual smoke — pause cuts audio**

While a long `narrate_verbatim` is playing, click the Controller's Pause button.
Expected: audio stops within ~100ms; caption stays on screen; Resume kicks the next item (does not replay the cut-off one).

- [ ] **Step 15.6: Manual smoke — fallback**

Run: `HUMANOIDE_TTS_DISABLED=1 pnpm dev`
Expected: app behaves identically to pre-TTS — captions only, no audio, no warnings about missing voice.

- [ ] **Step 15.7: Manual smoke — missing voice**

Temporarily rename `resources/voices/en_US-amy-medium/model.onnx` to `model.onnx.bak`. Run: `pnpm dev` (without `HUMANOIDE_TTS_DISABLED`).
Expected: captions still appear; no audio; Controller event log shows one `TTS disabled: ...` warning entry. Rename back when done.

- [ ] **Step 15.8: Manual smoke — Zoom**

With Zoom open, start a meeting (just yourself), screen-share the Narration window with **Share Sound** enabled, run a demo.
Expected: another machine joined to the meeting hears the TTS audio cleanly.

- [ ] **Step 15.9: Final commit (if any docs/test tweaks emerged)**

If smoke testing surfaced any small fixes (missed log message, typo in README, etc.), commit them now:

```bash
git add -A
git commit -m "fix(tts): smoke-test follow-ups"
```

- [ ] **Step 15.10: Confirm clean tree**

Run: `git status`
Expected: clean.

---

## Verification Summary

After all tasks:

- [ ] All unit tests pass (`pnpm test`).
- [ ] Typecheck passes (`pnpm typecheck`).
- [ ] Build passes (`pnpm build`).
- [ ] Voice audible in `pnpm dev` with default settings.
- [ ] Pause/Stop semantics match the spec (current cut, queue suspended/flushed).
- [ ] `HUMANOIDE_TTS_DISABLED=1` reverts to today's behavior.
- [ ] Missing voice files surface one warn and don't break the demo.
- [ ] Zoom "Share Sound" delivers the audio to a second participant.
- [ ] README documents setup, env flags, and Zoom note.
- [ ] No `console.log` in shipped code (existing project rule).
- [ ] No secrets, hardcoded paths beyond `process.resourcesPath` / `app.getAppPath()`.

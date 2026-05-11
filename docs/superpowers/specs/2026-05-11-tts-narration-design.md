# Live TTS Narration — Design

**Date:** 2026-05-11
**Status:** Approved (brainstorming complete; implementation plan to follow)
**Scope:** Add local, offline text-to-speech to the existing `narrate` / `narrate_verbatim` flow. Every caption shown on the Narration window is also spoken aloud through the renderer's audio output, where Zoom's "Share Sound" picks it up and delivers it into the call. No virtual mic, no STT, no cloud TTS.

---

## 1. Problem

`agent_humanoide` runs LLM-driven live demos. The agent calls `narrate({ text })` and `narrate_verbatim({ text })` MCP tools to drive captions on a dedicated Narration window (`src/renderer/narration/App.tsx`). The captions are visual only.

For a "voiceover demo" experience — and to land scripted `say` blocks audibly — we want a voice to read the captions aloud during the demo, captured by Zoom/Meet/Teams via standard "Share Sound" screen-share audio.

Out of the POC scope today: voice (TTS/STT). This design lifts the TTS half of that exclusion.

## 2. Desired state

- The Narration window plays audio in addition to showing the caption. Captions still appear *immediately* on `narrate()` (today's behavior). Audio plays serially, in order, lagging the caption by ~200–500 ms of synthesis time on Apple Silicon.
- Pause and Stop cut audio mid-word (matches `Performer` abort semantics).
- Audio is produced locally by `sherpa-onnx-node` running a Piper-format VITS voice. No network calls.
- Presenter enables Zoom's "Share computer sound" once; no virtual audio device required.
- Failure modes are graceful: missing model, missing native binary, or synth errors fall back to today's text-only behavior with one warning event.

## 3. Architecture overview

```
┌─────────────────────── main process ───────────────────────┐
│                                                            │
│  narrate.ts (MCP tool)                                     │
│    │                                                       │
│    ├─► sendToNarration(NarrationCaption, …)  ─────────┐    │
│    │                                                  │    │
│    └─► tts.speak(id, text)                            │    │
│           │                                           │    │
│           ▼                                           │    │
│        TtsService                                     │    │
│           │  (single-worker synth queue, len ≤ 8)     │    │
│           ▼                                           │    │
│        TtsEngine (port)                               │    │
│           │                                           │    │
│           ▼                                           │    │
│        SherpaTtsEngine (adapter)                      │    │
│           │   sherpa-onnx-node + Piper VITS voice     │    │
│           ▼                                           │    │
│        { samples: Float32Array, sampleRate }          │    │
│           │                                           │    │
│           └─► sendToNarration(NarrationAudio,         │    │
│                  { kind: 'play', id, samples, sr })   │    │
│                                                       │    │
└───────────────────────────────────────────────────────│────┘
                                                        │
                                                        ▼
┌──────────── renderer (narration window) ──────────────────┐
│                                                            │
│  preload/narration.ts                                      │
│     onNarrate(text, verbatim)     ──►  App.tsx caption     │
│     onAudio(payload)              ──►  AudioQueue          │
│                                                            │
│  AudioQueue                                                │
│     - single AudioContext                                  │
│     - serial AudioBufferSourceNode chain                   │
│     - pause / resume / clear                               │
│                                                            │
└────────────────────────────────────────────────────────────┘
```

| Window | Audio responsibilities |
|---|---|
| Controller | None. Receives a `SystemEvent` warning if TTS fails to init. |
| Viewport | None. |
| **Narration** | Owns the single `AudioContext` and the `AudioQueue`. Plays PCM that main ships over IPC. |

## 4. Components

### 4.1 `TtsEngine` port — `src/main/tts/engine.ts`

```typescript
export interface TtsEngine {
  synthesize(text: string, signal?: AbortSignal): Promise<TtsResult>;
}

export interface TtsResult {
  samples: Float32Array;   // mono PCM
  sampleRate: number;      // e.g. 22050
}
```

Pure port — no Sherpa import. Keeps the adapter swappable (Piper-CLI, macOS `say`, cloud) without touching callers. Only one adapter ships today.

### 4.2 `SherpaTtsEngine` adapter — `src/main/tts/sherpa-engine.ts`

- Wraps `sherpa-onnx-node`'s offline TTS API.
- Loads the voice model lazily on first `synthesize()` call (`createOfflineTts({ model: { vits: { model, tokens, dataDir } } })`).
- Reuses one TTS instance per process.
- Cooperates with `AbortSignal`: checks signal before/after the sync `generate()` call; throws an `AbortError` if cancelled.
- Maps Sherpa's `{ samples: Float32Array, sampleRate: number }` directly to `TtsResult`.

### 4.3 `TtsService` orchestrator — `src/main/tts/service.ts`

The piece responsible for *when* and *how often* synthesis happens.

- Owns a **single-worker synth queue** (bounded length 8). Reason: VITS at medium quality peaks ~1 CPU core; running two synths concurrently buys nothing and burns budget.
- Methods:
  - `speak(id: number, text: string): void` — enqueue.
  - `pause(): void` — abort in-flight, suspend draining, ship `{ kind: 'pause' }` to renderer.
  - `resume(): void` — resume draining, ship `{ kind: 'resume' }`.
  - `stop(): void` — abort in-flight, flush queue, ship `{ kind: 'stop' }`.
  - `dispose(): void` — release engine.
- On queue overflow: drops the *oldest pending* item, logs `level: 'info'`.
- On synth error: logs, drops the offending utterance, continues with the next. Never throws to the caller.
- On engine init failure: marks itself disabled. Subsequent `speak()` calls are no-ops. Emits one `SystemEvent` to the controller: `"TTS disabled: <reason>"`.

### 4.4 `AudioQueue` renderer player — `src/renderer/narration/audio-queue.ts`

Serial player driven by `AudioBufferSourceNode` chain.

- Single `AudioContext` for the window lifetime.
- `enqueue({ id, samples, sampleRate })`: creates an `AudioBuffer`, copies samples in, creates a source node, hooks `onended` to advance the chain.
- `pause()`: `audioContext.suspend()`. The in-flight source is discarded; on resume, the queue picks up the *next* item, not the cut-off one.
- `resume()`: `audioContext.resume()`. If the queue is non-empty, kicks the chain.
- `clear()`: `source.stop()`, empties the queue.
- First user-gesture: on Narration window load, an inert no-op handler ensures the AudioContext is in a `running` state. (Electron's Chromium has the same autoplay policy as the browser; one synthetic gesture or `autoplayPolicy: 'no-user-gesture-required'` in `webPreferences` handles it.)

### 4.5 Updated `narrate.ts` MCP tool — `src/main/mcp/tools/narrate.ts`

```typescript
// Pseudocode (matches existing style)
{
  name: 'narrate',
  handler: async ({ text }) => {
    const id = ctx.nextUtteranceId();
    ctx.sendToNarration(CHANNELS.NarrationCaption, { text, verbatim: false });
    ctx.sendToController(CHANNELS.SystemEvent, { text: `narrate("${truncate(text)}")`, level: 'tool' });
    ctx.tts.speak(id, text);                      // fire-and-forget
    return { ok: true };
  },
}
```

Identical change for `narrate_verbatim`. The two send paths are independent; the tool returns immediately and the caption never waits on synthesis.

### 4.6 `ToolContext` extension — `src/main/mcp/context.ts`

Adds:
- `tts: TtsService`
- `nextUtteranceId(): number` (session-monotonic counter)

### 4.7 DemoStateMachine wiring

Existing transitions gain TTS hooks:

| Transition | TTS action |
|---|---|
| `running → paused` | `tts.pause()` |
| `paused → running` | `tts.resume()` |
| `* → stopped` | `tts.stop()` |
| `* → done` | `tts.stop()` (defensive; drains backlog) |
| `* → errored` | `tts.stop()` |

## 5. Data flow

### 5.1 Happy path

1. Agent runs `humanoide narrate '{"text":"..."}'`.
2. Tool wrapper POSTs to the main-process HTTP tool server.
3. `narrate.ts` handler: ships `NarrationCaption` to the Narration window *immediately*. Caption renders.
4. Same handler: calls `tts.speak(id, text)`. Enqueues `{ id, text }` in `TtsService`'s synth queue. Returns.
5. Synth worker (single, async): pops item, creates `AbortController`, calls `engine.synthesize(text, ac.signal)`.
6. On resolve: `sendToNarration(NarrationAudio, { kind: 'play', id, samples, sampleRate })`.
7. Renderer `AudioQueue.enqueue(payload)` builds the `AudioBuffer`, appends to chain. Plays after current source ends.

### 5.2 Pause / Resume / Stop

See section 4.3 (TtsService) and 4.4 (AudioQueue). Both halves cooperate: main drops in-flight synth + stops draining; renderer suspends or clears its chain.

### 5.3 Pause-during-synth race

When `pause()` is called *after* `engine.synthesize()` resolves but *before* the IPC send, the worker re-checks state. If `paused`, the PCM is *held* (not sent) and queued to emit on `resume()`. Avoids losing or playing a single utterance at the pause boundary.

## 6. IPC contract

One new channel. Discriminated-union payload.

```typescript
// src/shared/ipc-contracts.ts
export const CHANNELS = {
  // ...existing
  NarrationAudio: 'narration:audio',
} as const;

export type NarrationAudioPayload =
  | { kind: 'play'; id: number; samples: Float32Array; sampleRate: number }
  | { kind: 'pause' }
  | { kind: 'resume' }
  | { kind: 'stop' };
```

**Transport:** Electron `webContents.send` structured-clones `Float32Array` natively. A typical 3-second utterance at 22.05 kHz is ~265 KB — well within IPC sanity. No transferables / SharedArrayBuffer.

**Correlation:** the `id` ties an audio buffer to its caption. Informational today (not drawn in UI); useful for debugging "why didn't this caption speak."

**Window-destroyed guard:** every send goes through `sendToNarration`, which already does `BrowserWindow.isDestroyed()` checks.

## 7. Voice, model, configuration

### 7.1 Default voice

`en_US-amy-medium` — Piper-format VITS, `medium` quality tier (~63 MB model.onnx + tiny tokens.txt + config.json). Calm, neutral US female. CC-BY 4.0 from the Piper voices Hugging Face repo.

Quality trade-off: `low` (~20 MB) sounds robotic; `high` (~110 MB) bloats the bundle; `medium` is the sweet spot for screen-share audio.

### 7.2 Files on disk

```
resources/
  voices/
    en_US-amy-medium/
      model.onnx
      tokens.txt
      config.json
      LICENSE.txt
```

`resources/voices/` is gitignored except `.gitkeep` and `LICENSE.txt`. The model is fetched via `pnpm setup-voice` (script described below). No 60+MB blobs in git.

### 7.3 Setup script — `scripts/fetch-voice.ts`

- Downloads `model.onnx`, `tokens.txt`, `config.json` from the official Piper voices Hugging Face repo into `resources/voices/en_US-amy-medium/`.
- Idempotent: skips files that exist and match expected SHA-256 (checksums baked into the script).
- Exposed as `pnpm setup-voice` in `package.json`.
- README "Setup" section documents the new step between `pnpm install` and `pnpm dev`.

### 7.4 Voice path resolution (runtime)

```typescript
function resolveVoiceDir(): string {
  const fromEnv = process.env.HUMANOIDE_TTS_VOICE;
  if (fromEnv) return fromEnv;
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'voices/en_US-amy-medium');
  }
  return path.join(app.getAppPath(), 'resources/voices/en_US-amy-medium');
}
```

### 7.5 Environment flags

| Var | Purpose |
|---|---|
| `HUMANOIDE_TTS_VOICE` | Absolute path to a Piper voice directory. Override default. |
| `HUMANOIDE_TTS_DISABLED=1` | Skip Sherpa init entirely. Falls back to text-only narration (today's behavior). |
| `HUMANOIDE_TTS_RATE` | Optional float, e.g. `1.1` for 10% faster. Default `1.0`. |

### 7.6 First-utterance latency

Sherpa lazy-loads the model on first `synthesize()` call. Cold synthesis adds ~1–2 s; warm calls are ~200–500 ms on Apple Silicon for a sentence. To hide cold start, `SherpaTtsEngine` exposes `warmup()` which the main process fires after the Narration window finishes loading: a `synthesize("hi")` whose PCM is discarded.

### 7.7 Rate control

`HUMANOIDE_TTS_RATE` is read once at `SherpaTtsEngine` construction and passed as Sherpa's `speed` parameter on every `generate()` call (Sherpa convention: `speed > 1.0` is faster, `< 1.0` is slower). Default `1.0`. No per-utterance override in this iteration.

## 8. Error handling

| Failure | Behavior |
|---|---|
| `sherpa-onnx-node` native binary missing / wrong arch | Engine init throws once at first `speak()`. Service catches, logs, disables itself. Subsequent `speak()` calls are no-ops. One `SystemEvent` `level: 'warn'`: `"TTS disabled: native binary unavailable"`. |
| Voice files missing | Same path. Message: `"TTS voice not found at <path>. Run: pnpm setup-voice"`. |
| `synthesize()` throws mid-utterance | Caught in worker. Log. Drop utterance. Caption already on screen, unaffected. |
| `AbortSignal` fires during synthesis | Worker treats rejection as expected. No log noise. |
| `AudioContext` suspended (autoplay policy) | First `play` calls `audioContext.resume()`. If still suspended, log once; buffers play when context unlocks. `webPreferences.autoplayPolicy: 'no-user-gesture-required'` is set on the Narration window to make this a non-issue in practice. |
| Renderer IPC after window destroyed | `BrowserWindow.isDestroyed()` guard in `sendToNarration`. |
| Pause races synth-completing | Worker holds the PCM if `state === 'paused'` after resolve; emits on `resume()`. |
| Synth queue overflow (agent rapid-fires) | Bounded queue length 8. Drops oldest pending. Logs `level: 'info'`. |

**Design intent:** TTS is purely additive. No failure mode breaks the demo. The fallback is always today's text-only behavior.

## 9. Testing

Target: 80%+ coverage on new code (TDD, tests first).

### 9.1 Unit

- **`src/main/tts/service.test.ts`** — queue ordering, single-worker invariant, abort flushes pending, pause holds in-flight PCM, resume emits held PCM, stop empties queue, overflow drops oldest. Uses a `FakeTtsEngine` returning a deterministic `Float32Array` after a configurable delay.
- **`src/main/tts/sherpa-engine.test.ts`** — adapter contract: maps Sherpa output to port shape, propagates `AbortSignal`, lazy-init happens exactly once. `sherpa-onnx-node` is mocked via `vi.mock`; no model file in test env.
- **`src/renderer/narration/audio-queue.test.ts`** — serial chaining via an injected `AudioContext` stub. Pause discards in-flight; resume continues with next item; stop clears. Logic-only Player class with `play()` / `onended` stub (no real Web Audio in vitest).

### 9.2 Integration

- **`tests/narrate-tool-tts.test.ts`** — calling the `narrate` MCP tool emits both `NarrationCaption` *and* `NarrationAudio: { kind: 'play' }` for the same `id`. Calling it during paused state emits caption but no audio.
- **`tests/tts-fallback.test.ts`** — when `SherpaTtsEngine` constructor throws (simulated), narrate still sends caption and never sends audio. Controller gets one warn `SystemEvent`.

### 9.3 Manual smoke (documented in PR)

- `pnpm dev`, autostart an example runbook, hear audio in macOS speakers.
- Same flow with Zoom open + "Share Sound" enabled — participant hears narration.
- Pause mid-utterance: audio cuts within ~100 ms.
- Set `HUMANOIDE_TTS_DISABLED=1`: app runs identically to today.
- Delete `resources/voices/`: app boots, captions display, no audio, one warn event in controller.

## 10. Out of scope

Explicit non-goals for this work:

- Virtual mic / BlackHole routing (Zoom path B).
- STT / barge-in / voice prompts.
- Per-runbook or per-step voice selection.
- SSML, prosody markup, expressive controls beyond `HUMANOIDE_TTS_RATE`.
- Recording narration audio for replay.
- UI volume/rate controls in the Controller (env flags only for POC).
- Code signing / notarization of the bundled native module.
- Auto-update of voice models.
- Multi-language runbooks.
- Multiple concurrent demos / TTS instances.

## 11. Risk register

| Risk | Likelihood | Mitigation |
|---|---|---|
| `sherpa-onnx-node` prebuild missing for darwin-arm64 | Low | Verify on npm before commit. If absent, pin a working version or build from source. README troubleshooting note. |
| First-utterance cold start ~1–2 s feels laggy | Medium | `warmup()` after Narration window load. Doesn't block startup. |
| Float32 IPC for long utterances (>10 s) hits structured-clone perf | Low | Bounded by typical caption length. If it becomes a problem, chunk PCM into ~1 s slices over the same channel (no redesign). |
| Voice license terms not redistribution-friendly | Low | Piper Amy voice is CC-BY 4.0. Bundle `LICENSE.txt` next to the model. |
| Electron autoplay policy blocks first audio | Low | `autoplayPolicy: 'no-user-gesture-required'` on Narration window's `webPreferences`. Also `audioContext.resume()` defensively on first enqueue. |

## 12. File map

**New:**

```
src/main/tts/
  engine.ts             # TtsEngine port
  sherpa-engine.ts      # adapter wrapping sherpa-onnx-node
  service.ts            # orchestrator + synth queue
  index.ts              # factory wiring
src/renderer/narration/
  audio-queue.ts        # renderer-side serial player
scripts/
  fetch-voice.ts        # pnpm setup-voice
resources/voices/.gitkeep
resources/voices/LICENSE.txt
tests/narrate-tool-tts.test.ts
tests/tts-fallback.test.ts
src/main/tts/service.test.ts
src/main/tts/sherpa-engine.test.ts
src/renderer/narration/audio-queue.test.ts
```

**Modified:**

```
src/main/mcp/tools/narrate.ts     # fire tts.speak after sending caption
src/main/mcp/context.ts           # add tts + nextUtteranceId
src/main/index.ts                 # instantiate TtsService, warmup, wire state machine
src/preload/narration.ts          # expose onAudio listener
src/renderer/narration/App.tsx    # mount AudioQueue
src/shared/ipc-contracts.ts       # +NarrationAudio channel and payload
package.json                      # +sherpa-onnx-node dep, +setup-voice script
README.md                         # setup step, env flags, Zoom "Share Sound" note
```

---

## Approval

- [x] Architecture & components (Section 4)
- [x] Data flow & IPC contract (Sections 5–6)
- [x] Voice, model bundling, configuration (Section 7)
- [x] Error handling, testing, scope, risks (Sections 8–11)
- [ ] User reviewed written spec — pending

Next step after user review: invoke `writing-plans` skill to produce the implementation plan at `docs/superpowers/plans/2026-05-11-tts-narration.md`.

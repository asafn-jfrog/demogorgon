# Long-Lived TTS Worker Engine — Design

**Date:** 2026-05-12
**Status:** Approved (brainstorming complete; implementation plan to follow)
**Scope:** Replace the per-utterance subprocess TTS engine with a long-lived worker that loads the sherpa-onnx model once at first use, then synthesizes and plays subsequent utterances over a JSON-line stdio protocol. Eliminates the ~1–2 s sherpa cold start that is currently paid on every utterance.

---

## 1. Problem

Today's production path (`SubprocessTtsEngine` + `scripts/tts-speak.mjs`) spawns a fresh vanilla-Node subprocess for every utterance. Each subprocess imports `sherpa-onnx-node`, constructs `OfflineTts` with the Piper VITS model, synthesizes one utterance, plays it via `afplay`, and exits. Model load dominates wall-clock: ~1–2 s on Apple Silicon, paid every time.

For a live demo, this means each `narrate()` call introduces audible latency between the caption appearing and the voice starting. The kickoff narration trick hides the cost of the *first* utterance under app startup, but every subsequent utterance still re-pays it.

A persistent worker that loads the model once and accepts multiple synth commands over its lifetime removes that per-utterance cost.

## 2. Desired state

- First utterance after `pnpm dev` startup pays a one-time ~1–2 s cold start (same as today, hidden under the kickoff line).
- Second and subsequent utterances start audibly within ≤ ~200 ms of `narrate()` being called (sherpa generate + afplay launch, no model load).
- Pause/stop still cut audio mid-word within ~100 ms.
- A worker crash (sherpa segfault, OOM) does not kill the app: the next `synthesize()` call respawns transparently. If the new worker fails before its first successful synth, TTS gets one-way disabled by the existing `TtsService.firstCallSucceeded` policy.
- No orphaned workers after `pnpm dev` exit (Ctrl+C, Cmd+Q, or hard kill). Verifiable with `pgrep -f tts-worker.mjs`.
- All existing tests stay green. New engine has ≥ 90% line coverage matching the `SubprocessTtsEngine` bar.

## 3. Architecture overview

Two new files, one factory edit, one Electron-lifecycle wire-up. Everything else is unchanged.

```
src/main/tts/
  engine.ts                ← unchanged port; gains optional dispose()
  service.ts               ← + dispose() that delegates to engine
  subprocess-engine.ts     ← kept; no longer wired by factory
  worker-engine.ts         ← NEW: long-lived worker adapter
  worker-engine.test.ts    ← NEW: spawn injected, fake child pipes
  index.ts                 ← factory swaps to WorkerTtsEngine

scripts/
  tts-speak.mjs            ← kept (per-utterance; diagnostic only)
  tts-worker.mjs           ← NEW: persistent worker; JSON-line stdio

src/main/index.ts          ← app.on('before-quit') → tts.dispose()
```

**Data flow per utterance:**

```
TtsService.drain()
  └─► engine.synthesize(text, signal)
        ├─► ensureWorker()                            // lazy spawn + READY handshake
        ├─► stdin.write({cmd:"synth", id, text, rate}\n)
        ├─► [signal.abort] stdin.write({cmd:"abort", id}\n)
        │
        │   ── worker process ──
        │   sherpa.generate({text, sid:0, speed:rate})
        │   writeWave(wav)
        │   spawn afplay
        │   await afplay exit (or SIGTERM via abort path)
        │   ──
        │
        └─◄ stdout: {kind:"done", id, ok:true|false, err?}\n
              → resolve TtsResult({samples: Float32Array(0), sampleRate: 22050})
              → or reject (AbortError-named if err === "aborted", plain Error otherwise)
```

## 4. Design decisions

| Decision | Choice | Why |
|---|---|---|
| Abort transport | Stdin control message `{cmd:"abort", id}` | Single transport for all commands; readline 'line' event fires immediately during afplay (event loop idle); easy to unit-test with fake pipes; no signal/race surface. |
| Crash policy | Lazy auto-respawn on next `synthesize()` | No watchdog state machine. Inherits existing `firstCallSucceeded` policy from `TtsService` for the give-up path. |
| Factory selection | Always build `WorkerTtsEngine`; keep `SubprocessTtsEngine` source | No env-toggle to maintain. Subprocess engine + script stay available for diagnostics (`tts-speak.mjs` standalone smoke) but are off the production path. |
| Worker pool size | N = 1 | Synth is serial through `TtsService`'s queue today; a pool adds complexity without UX benefit. |
| `playedExternally` flag | Defer; keep `Float32Array(0)` sentinel | Touched-area cleanup is tempting but expands scope. Recoded later if/when a second non-side-effect engine appears. |

## 5. Wire protocol

Newline-delimited JSON over stdio. UTF-8. `\n`-terminated. No `\r`.

**Parent → worker (stdin):**

| `cmd` | Payload | When |
|---|---|---|
| `synth` | `{ id: number, text: string, rate: number }` | Per utterance |
| `abort` | `{ id: number }` | Cancel in-flight; non-matching id ignored worker-side |
| `quit` | `{}` | Graceful shutdown; worker drains current synth and exits 0 |

**Worker → parent (stdout):**

| `kind` | Payload | When |
|---|---|---|
| `ready` | `{ sampleRate: number }` | Once, after sherpa model load completes. `sampleRate` is informational only — the engine reports `22050` in its played-externally sentinel regardless, matching today's `SubprocessTtsEngine`. |
| `done` | `{ id, ok: true }` | Successful synth + playback |
| `done` | `{ id, ok: false, err: string }` | Synth or playback failed (incl. `err: "aborted"`) |
| `log` | `{ level: "info"\|"warn"\|"error", msg: string }` | Diagnostic; engine forwards as `controller:system-event` |

**Worker → parent (stderr):** free-form text reserved for unrecoverable startup errors (sherpa module not loadable, voice files missing). Parent treats any pre-`ready` stderr as init failure: the first synth call's promise rejects with the stderr contents and `TtsService` disables.

**Protocol invariants:**

- Worker emits exactly one `done` per `synth`. Ordered by `id`.
- Aborted synths return `{ok: false, err: "aborted"}`. Engine maps that to an `Error` with `name === "AbortError"` so `TtsService.drain()`'s existing aborted branch handles it unchanged.
- One JSON line in → at most one JSON line out (per command). No batching, no reordering.
- `id` is monotonic from the engine's perspective; the worker treats it as opaque.

## 6. Engine state machine

`WorkerTtsEngine` (in `src/main/tts/worker-engine.ts`) holds:

```
worker:        ChildProcess | null
workerReady:   Promise<void> | null   // resolves on first {kind:"ready"} line
inflight:      { id, resolve, reject, signal, abortListener } | null
disposed:      boolean
nextId:        number                 // monotonic, engine-local
```

**`synthesize(text, signal)`:**

1. If `disposed` → throw `Error('disposed')`.
2. If `signal?.aborted` → throw AbortError-shaped `Error`.
3. `id = ++this.nextId`.
4. `await this.ensureWorker()` — may throw on init failure.
5. Set `this.inflight = { id, resolve, reject, signal, abortListener }`.
6. `worker.stdin.write(JSON.stringify({cmd:"synth", id, text, rate: this.speed}) + "\n")`.
7. Wire `signal.addEventListener('abort', abortListener)` where `abortListener` writes `{cmd:"abort", id}\n` to worker stdin (idempotent — flagged so only the first abort fires).
8. Return the promise from the `inflight` slot. Resolves with `{samples: new Float32Array(0), sampleRate: 22050}` on `{ok:true}` (the established "played externally" sentinel). Rejects on `{ok:false}` or worker exit.

**`ensureWorker()`:**

- If `worker && workerReady` settled OK → return its resolved promise (no-op).
- Else spawn `findNodeBin()` + `scripts/tts-worker.mjs --voice-dir <dir>`, pipe stdio. Attach readline on stdout. Buffer stderr until READY.
- `workerReady = new Promise(...)`. Resolves on first `{kind:"ready"}` line. Rejects on worker `exit` before READY, with the buffered stderr as the error message.
- Concurrent first-synth calls all `await` the same `workerReady` — single spawn.

**Stdout line handler:**

- `ready` → resolve `workerReady` (once).
- `done` matching `inflight.id` → resolve or reject inflight; remove `abortListener`; clear `this.inflight`.
- `done` with non-matching id → drop (defensive; protocol guarantees one-per-synth).
- `log` → forward to controller via injected `sendLog` callback.

**Worker exit handler:**

- Clear `worker`, `workerReady`.
- If `inflight` is set → reject with `Error('worker exited unexpectedly: <buffered stderr>')`; clear `inflight`.
- Do **not** respawn here. Next `synthesize()` call hits `ensureWorker()`, which spawns fresh.

**`dispose()`:**

- Idempotent. Set `disposed = true`.
- If `worker`: write `{cmd:"quit"}\n`, wait 500 ms; if still alive, `worker.kill('SIGTERM')`; wait another 500 ms; if still alive, `kill('SIGKILL')`.
- If `inflight` is set → reject with `Error('disposed')`.

**Abort edge cases:**

- Abort arrives before the synth line is flushed: writes queue in order, so worker sees `synth N` then `abort N` and aborts before afplay starts. ✓
- Abort arrives after worker already wrote `done`: stdout line was already processed → `inflight` is null, so we just write the abort line for a non-current id; worker drops it. ✓
- Worker crashes mid-synth: `exit` handler rejects `inflight`. Abort listener still wired to signal but writing to closed stdin throws — caught and ignored. ✓

## 7. Worker script (`scripts/tts-worker.mjs`)

Persistent ESM script. Argv: `--voice-dir <abs path>`. Speed comes per-command in the `synth` payload.

**Boot sequence:**

```
1. parse argv → voiceDir
2. validate voice files exist on disk
3. import sherpa-onnx-node
4. construct OfflineTts({ model.vits, maxNumSentences: 1 })
5. emit {kind:"ready", sampleRate: tts.sampleRate}
6. readline(process.stdin) — dispatch on cmd
```

**Per command:**

- `synth` → call `tts.generate({text, sid:0, speed: rate})` (sync, ~200–500 ms). `writeWave` to a temp file in `mkdtempSync(tmpdir())`. `spawn('afplay', [wavPath])`. Await afplay exit. Emit `{kind:"done", id, ok:true}` or `{ok:false, err: ...}`. Clean up the temp dir.
- `abort` → if there is an in-flight `afplay` child for the matching id, `child.kill('SIGTERM')`. The synth handler observes the signal and emits `{kind:"done", id, ok:false, err:"aborted"}`. If no matching id is in-flight, ignore.
- `quit` → wait for current synth (if any) to drain, then `process.exit(0)`.

**Shutdown safety nets:**

```
process.on('SIGTERM', () => safeShutdown(143));
process.on('SIGINT',  () => safeShutdown(130));
process.stdin.on('close', () => safeShutdown(0));   // parent gone or pipe broken

function safeShutdown(code) {
  if (afplayChild && !afplayChild.killed) {
    try { afplayChild.kill('SIGTERM'); } catch {}
  }
  process.exit(code);
}
```

The `stdin.close` handler is the critical orphan guard. If Electron's main process dies without sending SIGTERM, our stdin pipe (Electron's stdout-to-us) closes within ms, fires `'close'`, and we tear down — afplay cannot keep playing into the demo.

**Concurrency model inside the worker:** readline stays flowing — every `line` event dispatches by `cmd` immediately. `synth` commands are queued onto a serial promise chain (`currentSynth = currentSynth.then(() => handleSynth(cmd))`) so at most one synth runs at a time. `abort` and `quit` execute synchronously in the line handler regardless of what's in flight: `abort` matches against the current in-flight `synth`'s id and signals it (kills afplay if running); `quit` sets a shutting-down flag and exits once the current synth resolves. The parent's serial queue means in practice the synth chain is rarely deeper than length 1, but the queue removes any cross-talk if the parent pipelines.

## 8. Process lifecycle wiring

**`src/main/tts/engine.ts`:**

```ts
export interface TtsEngine {
  synthesize(text: string, signal?: AbortSignal): Promise<TtsResult>;
  dispose?(): Promise<void>;   // new, optional
}
```

**`src/main/tts/service.ts`:** add

```ts
async dispose(): Promise<void> {
  this.stop();
  if (this.engine.dispose) await this.engine.dispose();
}
```

**`src/main/tts/index.ts`:** factory swaps the engine:

```ts
const engine = new WorkerTtsEngine({
  voiceDir: opts.voiceDir,
  scriptPath: opts.scriptPath,     // now points at tts-worker.mjs
  speed: opts.speed,
  sendLog: opts.sendToController,  // for {kind:"log"} forwarding
});
```

**`src/main/index.ts`:**

- `resolveScriptPath()` updated to return the absolute path to `scripts/tts-worker.mjs` (dev) or the packaged equivalent.
- New shutdown hook:

```ts
let ttsDisposed = false;
app.on('before-quit', async (e) => {
  if (ttsDisposed) return;
  e.preventDefault();
  ttsDisposed = true;
  await tts.dispose();
  app.quit();
});
```

The `preventDefault` + flag pattern defers the quit until the worker is gone, then re-quits cleanly.

**Three exit paths covered:**

1. **Ctrl+C in `pnpm dev`** → SIGINT to foreground process group → worker (not detached) receives SIGINT → its handler kills afplay, exits.
2. **Cmd+Q / window-all-closed** → `before-quit` fires → `tts.dispose()` → worker gets `quit` cmd → graceful exit (SIGTERM after 500 ms grace; SIGKILL after another 500 ms).
3. **Electron main crashes hard** → no signal, no will-quit → worker's `process.stdin.on('close')` fires → safeShutdown → exit.

## 9. Test plan

**`src/main/tts/worker-engine.test.ts` (new).** Pattern matches `subprocess-engine.test.ts`: inject `spawnFn`; fake child is an `EventEmitter` with stub `stdin` (Writable that records writes), `stdout`/`stderr` (Readable that callers can push lines into), and `kill()` recording signals.

Eleven test cases (target ≥ 90% line coverage on `worker-engine.ts`):

1. Lazy spawn — no `spawnFn` call on construction; one call on first `synthesize()`.
2. READY handshake — synth resolves only after `{kind:"ready"}` arrives.
3. Init failure — worker exits before READY; first synth rejects with buffered stderr.
4. Happy path — `synth` line written; fake `{kind:"done", id, ok:true}` line resolves with `{samples: Float32Array(0), sampleRate: 22050}`.
5. Synth error — `{ok:false, err:"..."}` rejects with that message and `name !== "AbortError"`.
6. Abort — `signal.abort()` writes `{cmd:"abort", id}`; subsequent `{ok:false, err:"aborted"}` rejects with `err.name === "AbortError"`.
7. Concurrent first synths — two `synthesize()` calls before READY; only one `spawnFn`; both resolve in order once READY + two `done` lines arrive.
8. Unexpected exit mid-synth — fake child emits `exit` while inflight; rejects with `worker exited unexpectedly: <stderr>`.
9. Lazy respawn — after unexpected exit, next `synthesize()` triggers a fresh `spawnFn`.
10. `dispose()` — writes `{cmd:"quit"}`; after grace `kill('SIGTERM')`; idempotent; rejects any inflight; subsequent `synthesize()` throws `'disposed'`.
11. `log` line — `{kind:"log", level:"info", msg:"..."}` is forwarded to the injected `sendLog`.

**`src/main/tts/service.test.ts`.** Add one test: `service.dispose()` delegates to `engine.dispose()` if present, no-ops otherwise. Existing tests untouched.

**`scripts/tts-worker.mjs`.** No unit test (imports native sherpa). Verified via:
- The engine unit tests above, which fully simulate the protocol.
- A standalone CLI smoke (added to README):
  ```
  printf '%s\n' '{"cmd":"synth","id":1,"text":"hello smoke test","rate":1.0}' \
    | /opt/homebrew/bin/node scripts/tts-worker.mjs \
        --voice-dir resources/voices/en_US-ryan-high
  # expect: {kind:"ready",...} then {kind:"done",id:1,ok:true}; audible "hello smoke test"
  ```

**Untouched tests (must stay green):** `subprocess-engine.test.ts`, `sherpa-engine.test.ts`, `narrate-tool-tts.test.ts`, `tts-fallback.test.ts`, `mcp-tools-narrative.test.ts`, `narration-routing.test.ts`.

**Manual smokes:**

1. Cold start hidden under kickoff — first `narrate` after `pnpm dev` startup speaks within demo setup time, no audible stall after the first utterance.
2. Second-utterance latency — measurably shorter than the first.
3. 10 rapid utterances — no leak, single worker pid (`pgrep -f tts-worker.mjs` returns one).
4. Mid-utterance pause cuts audio within ~100 ms.
5. Orphan check — after Ctrl+C, Cmd+Q, and `kill -9 <electron-main-pid>`, `pgrep -f tts-worker.mjs` returns nothing each time.
6. `HUMANOIDE_TTS_DISABLED=1 pnpm dev` — no worker spawn at all; captions still send.
7. `HUMANOIDE_TTS_RATE=1.3 pnpm dev` — audibly faster.

## 10. Out of scope (deferred)

- `playedExternally: true` explicit flag on `TtsResult` (replacing the `Float32Array(0)` sentinel) — kept as is to limit scope.
- Worker pool (N > 1) — synth is serial through `TtsService`; no UX benefit today.
- Cross-platform speaker — still Mac-only via afplay; Linux/Windows handled when needed.
- `@electron/rebuild` of `sherpa-onnx-node` against Electron headers — the worker approach makes the in-process path unnecessary, so this experiment stays parked.

## 11. Compatibility notes

- `TtsEngine` port gains an *optional* `dispose()`. Existing implementations (`SubprocessTtsEngine`, `SherpaTtsEngine`, `FakeTtsEngine`) need no changes.
- `TtsService` public API gains `dispose()`. Callers that already invoke `stop()` keep working; `dispose()` is additive for shutdown.
- The `Float32Array(0)` "played externally" sentinel contract is unchanged: `TtsService.drain()` already skips the `play` IPC event when `samples.length === 0`.
- Environment variables are unchanged: `HUMANOIDE_TTS_DISABLED`, `HUMANOIDE_TTS_VOICE`, `HUMANOIDE_TTS_RATE`, `HUMANOIDE_NODE_BIN` all behave identically.

## 12. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Worker process leaks across `pnpm dev` restarts in dev mode. | `stdin.close` safety net + manual `pgrep` smoke #5. |
| Sherpa segfault kills the worker mid-demo. | Lazy auto-respawn means the next `narrate()` recovers transparently; only a *back-to-back* failure trips one-way disable. |
| Worker writes large amounts of `log` output and slows the parent. | `sendLog` is async via IPC; logs are forwarded as discrete SystemEvents (same channel narrate errors already use). No buffering concerns. |
| Stdin write buffer fills if worker is stuck. | `child_process` default backpressure is honored by Node; worst case `synthesize()` hangs on the write until `dispose()` aborts it. Acceptable for POC. |
| First-synth latency increases (one extra spawn vs the current per-utterance model). | The first synth pays the same ~1–2 s sherpa cold start either way. Subsequent synths drop from ~1–2 s to ~0.2 s. Net win. |

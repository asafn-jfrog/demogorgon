import type { TtsEngine, TtsResult } from './engine';

/**
 * Maximum number of utterances tracked at once (in-flight + pending).
 * Lowered from 8 → 2 once expect_screen began firing captions at the
 * observation moment: deeper queues only aggravate audio lag, since the
 * agent no longer needs to pre-queue many narrations. When `speak()`
 * would push past this cap, the oldest pending item is dropped.
 */
const MAX_TRACKED_UTTERANCES = 2;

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
  private disabled = false;
  private disposed = false;
  // Sticks at true after the first successful synth. Used to distinguish
  // 'engine never worked' (auto-disable) from 'engine worked once but errored
  // on this utterance' (log + continue). Never reset; one-way flag.
  private firstCallSucceeded = false;
  private queue: QueueItem[] = [];
  private workerRunning = false;
  private state: State = 'running';
  private inFlightController: AbortController | null = null;
  private inFlightItem: QueueItem | null = null; // TODO: expose for UI progress display
  private heldPcm: { id: number; result: TtsResult } | null = null;
  // Resolvers waiting on `whenIdle()`. Drained inside `drain()`'s finally and
  // in `stop()` / `disable()` / `dispose()` — any state transition that
  // guarantees no further audio will play from the currently-tracked items.
  private idleWaiters: Array<() => void> = [];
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

  /**
   * Enqueue an utterance for synthesis.
   * - Safe to call while paused: items are queued and processed on resume.
   * - No-op when the service is stopped or disabled.
   * - When the in-flight + pending count would exceed MAX_TRACKED_UTTERANCES,
   *   the oldest pending item is dropped.
   */
  speak(id: number, text: string): void {
    if (this.disabled) return;
    if (this.state === 'stopped') return;
    if (this.queue.length + (this.workerRunning ? 1 : 0) >= MAX_TRACKED_UTTERANCES) {
      // Queue is guaranteed non-empty here by the guard above.
      const dropped = this.queue.shift()!;
      this.sendToController(this.channelSystemEvent, {
        text: `tts: dropped utterance ${dropped.id} (queue full)`,
        level: 'tool',
      });
    }
    this.queue.push({ id, text });
    this.kickWorker();
  }

  pause(): void {
    if (this.state !== 'running') return;
    this.state = 'paused';
    // When holdOnPauseRace is set, we let the in-flight synth complete so its
    // PCM can be retained for replay on resume(). Otherwise we abort it.
    if (!this.holdOnPauseRace && this.inFlightController) {
      this.inFlightController.abort();
    }
    this.sendToNarration(this.channelAudio, { kind: 'pause' });
  }

  resume(): void {
    if (this.state !== 'paused') return;
    this.state = 'running';
    this.sendToNarration(this.channelAudio, { kind: 'resume' });
    if (this.heldPcm) {
      const { id, result } = this.heldPcm;
      this.heldPcm = null;
      if (result.samples.length > 0) {
        this.sendToNarration(this.channelAudio, {
          kind: 'play', id, samples: result.samples, sampleRate: result.sampleRate,
        });
      }
    }
    this.kickWorker();
  }

  stop(): void {
    if (this.state === 'stopped') return;
    this.state = 'stopped';
    if (this.inFlightController) this.inFlightController.abort();
    this.queue = [];
    this.heldPcm = null;
    this.sendToNarration(this.channelAudio, { kind: 'stop' });
    // If the worker is mid-flight, drain()'s finally resolves waiters after
    // the abort propagates and the loop exits. If the worker isn't running
    // (stop called while idle or paused), resolve now — drain() won't be
    // entered again with the queue empty.
    if (this.isIdle()) this.resolveIdleWaiters();
  }

  /**
   * Reset internal lifecycle so the service can be reused for a new demo run.
   * - No-op when permanently disabled (one-way disable is preserved).
   * - Returns state from 'stopped' (or any other state) to 'running'.
   * - Aborts any in-flight synth (defensive; queue is already empty after stop()).
   * - Does NOT touch `firstCallSucceeded`: if the engine worked once, it has worked.
   */
  reset(): void {
    if (this.disabled) return;
    this.state = 'running';
    this.queue = [];
    this.heldPcm = null;
    if (this.inFlightController) this.inFlightController.abort();
    // workerRunning resets itself via the finally in drain()
    // If reset is called while not running, drain()'s finally won't fire and
    // any waiters held over from the prior demo would hang. Resolve them now.
    if (this.isIdle()) this.resolveIdleWaiters();
  }

  /**
   * Permanently disable the service. Aborts any in-flight synth, drops the queue,
   * clears held PCM, and emits one `TTS disabled: <reason>` SystemEvent. After this,
   * `speak()` is a no-op for the lifetime of the instance. Idempotent.
   */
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
    // Same reasoning as stop(): drain()'s finally handles the mid-flight
    // case; resolve now for the not-running case.
    if (this.isIdle()) this.resolveIdleWaiters();
  }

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

  /**
   * Resolves once the queue has fully drained — no in-flight synth and no
   * pending items. With the `say` engine, the worker's `await synthesize()`
   * blocks until macOS `say` exits, which is the same moment audio playback
   * finishes; so "queue empty + workerRunning false" == "all audio played
   * through CoreAudio". With engines that return PCM for the renderer's
   * AudioQueue (e.g. sherpa-onnx), drain here means "synthesis complete" —
   * the renderer may still be playing the most recently sent buffer for the
   * length of `samples.length / sampleRate` seconds. (Out of scope for this
   * iteration; the runbook agent uses `say`.)
   *
   * Resolves immediately if already idle. Multiple concurrent calls are fine;
   * each gets its own resolver. Pausing does NOT resolve waiters — pause just
   * defers work; the audio hasn't drained, it's deferred. Stop / disable /
   * dispose DO resolve waiters: in those states no further audio will play
   * from the currently-queued items.
   */
  whenIdle(): Promise<void> {
    if (this.isIdle()) return Promise.resolve();
    return new Promise<void>(resolve => {
      this.idleWaiters.push(resolve);
    });
  }

  private isIdle(): boolean {
    return !this.workerRunning && this.queue.length === 0;
  }

  private resolveIdleWaiters(): void {
    if (this.idleWaiters.length === 0) return;
    const waiters = this.idleWaiters.splice(0);
    for (const resolve of waiters) resolve();
  }

  /**
   * No-op. Previously fired a tiny synth to pay the cold-start cost up front.
   * With the subprocess engine, each utterance pays the cold-start cost on its
   * own process, and a warmup call would either spawn a doomed silent process
   * or audibly say "hi" at app startup. Both undesired. Kept as a method so
   * callers and tests don't break.
   */
  warmup(): void {
    return;
  }

  private kickWorker(): void {
    if (this.disabled) return;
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
          this.firstCallSucceeded = true;
        } catch (err) {
          const aborted = (err instanceof Error && err.name === 'AbortError') || ac.signal.aborted;
          this.inFlightController = null;
          this.inFlightItem = null;
          if (aborted) {
            continue;
          }
          if (!this.firstCallSucceeded) {
            const reason = err instanceof Error ? err.message : String(err);
            this.disable(reason || 'engine init failure');
            return;
          }
          const msg = err instanceof Error ? err.message : String(err);
          this.sendToController(this.channelSystemEvent, {
            text: `tts: synth error for ${item.id}: ${msg}`,
            level: 'tool',
          });
          continue;
        }
        this.inFlightController = null;
        this.inFlightItem = null;

        // Take a local snapshot: this.state may be mutated by pause()/stop()
        // callbacks that run before subsequent microtasks resume.
        const currentState = this.state as State;
        if (currentState === 'paused') {
          if (this.holdOnPauseRace) {
            this.heldPcm = { id: item.id, result };
          }
          break;
        }
        if (currentState === 'stopped') break;

        // Empty samples is the marker that the engine already played the audio
        // as a side effect (subprocess engine + afplay). Skip the IPC event so
        // we don't double-play through the renderer's AudioQueue.
        if (result.samples.length > 0) {
          this.sendToNarration(this.channelAudio, {
            kind: 'play',
            id: item.id,
            samples: result.samples,
            sampleRate: result.sampleRate,
          });
        }
      }
    } finally {
      this.workerRunning = false;
      // The loop exits when (a) the queue is empty, (b) state went paused, or
      // (c) state went stopped. (a) and (c) are "no more audio coming from
      // currently-tracked items" — resolve waiters. (b) leaves items in queue
      // for a future resume(); don't resolve. isIdle() captures (a)+(c) and
      // rejects (b), since pause never empties the queue.
      if (this.isIdle()) this.resolveIdleWaiters();
    }
  }
}

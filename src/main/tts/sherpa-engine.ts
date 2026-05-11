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
  generate(opts: { text: string; sid?: number; speed?: number }): { samples: Float32Array; sampleRate: number };
  sampleRate: number;
}

export class SherpaTtsEngine implements TtsEngine {
  private tts: OfflineTtsLike | null = null;
  private initError: Error | null = null;
  private initPromise: Promise<OfflineTtsLike> | null = null;
  private readonly voiceDir: string;
  private readonly speed: number;
  private readonly fsExists: (path: string) => boolean;

  constructor(opts: SherpaTtsEngineOptions) {
    this.voiceDir = opts.voiceDir;
    this.speed = opts.speed ?? 1.0;
    this.fsExists = opts.fsExists ?? existsSync;
  }

  /**
   * Synthesize `text` to PCM.
   *
   * - `signal` is checked only BEFORE the underlying sherpa call. The native
   *   `generate()` is synchronous and CPU-bound; mid-call cancellation is not
   *   possible without worker-thread isolation.
   * - The first call lazily constructs the sherpa TTS instance. If that
   *   initialization fails, the failure is cached and ALL subsequent calls
   *   throw the same error (init is non-retryable for the lifetime of this
   *   instance). `TtsService` reacts by entering its disabled state.
   */
  async synthesize(text: string, signal?: AbortSignal): Promise<TtsResult> {
    if (signal?.aborted) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }
    if (!this.tts && !this.initError) {
      this.initPromise ??= this.initTts();
      try {
        this.tts = await this.initPromise;
      } catch (err) {
        this.initError = err instanceof Error ? err : new Error(String(err));
      }
    }
    if (this.initError) throw this.initError;
    if (!this.tts) {
      // Defensive: unreachable given the guard above, but keeps the type checker
      // happy without `!` assertions and protects against future refactors.
      throw new Error('SherpaTtsEngine: TTS instance unexpectedly null after init');
    }

    const out = this.tts.generate({ text, sid: 0, speed: this.speed });
    // Copy into a V8-managed Float32Array. The native addon returns a Float32Array
    // backed by C++-allocated "external" memory, which Electron's V8 refuses to
    // hand back across some boundaries ("External buffers are not allowed").
    // The copy lives on the JS heap and is no longer external. Cost: one
    // ~250KB allocation per utterance — negligible for our use case, and the
    // copy is unavoidable when crossing the IPC boundary anyway.
    const samples = new Float32Array(out.samples);
    return { samples, sampleRate: out.sampleRate };
  }

  private async initTts(): Promise<OfflineTtsLike> {
    const model = join(this.voiceDir, 'model.onnx');
    const tokens = join(this.voiceDir, 'tokens.txt');
    const config = join(this.voiceDir, 'config.json');
    const espeakDir = join(this.voiceDir, 'espeak-ng-data');
    if (
      !this.fsExists(model) ||
      !this.fsExists(tokens) ||
      !this.fsExists(config) ||
      !this.fsExists(espeakDir)
    ) {
      throw new Error(
        `TTS voice not found at ${this.voiceDir} (need model.onnx, tokens.txt, config.json, espeak-ng-data/). Run: pnpm setup-voice`,
      );
    }
    const sherpa = (await import('sherpa-onnx-node')) as {
      OfflineTts?: new (cfg: unknown) => OfflineTtsLike;
      default?: { OfflineTts?: new (cfg: unknown) => OfflineTtsLike };
    };
    const Ctor = sherpa.OfflineTts ?? sherpa.default?.OfflineTts;
    if (!Ctor) throw new Error('sherpa-onnx-node: OfflineTts constructor not found');
    return new Ctor({
      model: {
        vits: { model, tokens, dataDir: espeakDir },
        debug: false,
        provider: 'cpu',
      },
      maxNumSentences: 1,
    });
  }
}

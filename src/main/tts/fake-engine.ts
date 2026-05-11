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

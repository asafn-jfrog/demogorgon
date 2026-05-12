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

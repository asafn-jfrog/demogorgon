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

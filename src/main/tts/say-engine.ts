import { spawn, type ChildProcess } from 'node:child_process';
import type { TtsEngine, TtsResult } from './engine';

export interface SayTtsEngineOptions {
  /** macOS `say` voice name (e.g. "Daniel (Enhanced)", "Alex", "Samantha"). Default "Daniel (Enhanced)". */
  voice?: string;
  /**
   * Speech rate as a multiplier vs the default WPM baseline. The baseline is
   * 175 WPM (macOS `say` default). speed=1.0 → 175 WPM, speed=1.2 → 210, etc.
   */
  speed?: number;
  /** Override the path to the `say` binary. Default "/usr/bin/say". */
  binPath?: string;
  /** Injection seam for tests. Defaults to node:child_process spawn. */
  spawnFn?: typeof spawn;
}

const DEFAULT_BASELINE_WPM = 175;
const PLAYED_EXTERNALLY_SAMPLE_RATE = 22050;

/**
 * Thin adapter over macOS `say`. Spawns a fresh `say` process per utterance,
 * which plays audio out the default system output directly. Resolves when
 * `say` exits successfully; rejects with AbortError-shaped error on abort.
 *
 * Latency to first audio is dramatically lower than the Piper/sherpa worker
 * path (no model load, no WAV write, no afplay handoff). Voice fidelity
 * depends on which voices the user has installed — Premium voices via System
 * Settings → Accessibility → Spoken Content sound noticeably more natural
 * than the defaults.
 *
 * Side-effect playback: audio plays inside the spawned subprocess. `samples`
 * is returned as an empty Float32Array so TtsService skips the IPC-to-renderer
 * AudioQueue path and doesn't double-play.
 */
export class SayTtsEngine implements TtsEngine {
  private readonly voice: string;
  private readonly speed: number;
  private readonly binPath: string;
  private readonly spawnFn: typeof spawn;

  constructor(opts: SayTtsEngineOptions = {}) {
    this.voice = opts.voice ?? 'Daniel (Enhanced)';
    this.speed = opts.speed ?? 1.0;
    this.binPath = opts.binPath ?? '/usr/bin/say';
    this.spawnFn = opts.spawnFn ?? spawn;
  }

  async synthesize(text: string, signal?: AbortSignal): Promise<TtsResult> {
    if (signal?.aborted) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }
    const wpm = Math.max(1, Math.round(DEFAULT_BASELINE_WPM * this.speed));
    return new Promise<TtsResult>((resolve, reject) => {
      const child: ChildProcess = this.spawnFn(
        this.binPath,
        ['-v', this.voice, '-r', String(wpm), text],
        { stdio: 'ignore' },
      );

      const abortListener = () => {
        try { child.kill('SIGTERM'); } catch { /* ignore */ }
      };
      if (signal) signal.addEventListener('abort', abortListener, { once: true });

      child.on('error', err => {
        if (signal) signal.removeEventListener('abort', abortListener);
        reject(err);
      });
      child.on('exit', (code, exitSignal) => {
        if (signal) signal.removeEventListener('abort', abortListener);
        if (exitSignal === 'SIGTERM' || exitSignal === 'SIGINT' || signal?.aborted) {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
          return;
        }
        if (code === 0) {
          resolve({ samples: new Float32Array(0), sampleRate: PLAYED_EXTERNALLY_SAMPLE_RATE });
          return;
        }
        reject(new Error(`say exited with code ${code}`));
      });
    });
  }
}

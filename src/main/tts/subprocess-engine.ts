import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';
import type { TtsEngine, TtsResult } from './engine';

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
function findNodeBin(): string {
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

export interface SubprocessTtsEngineOptions {
  /** Directory containing model.onnx, tokens.txt, config.json, espeak-ng-data/. */
  voiceDir: string;
  /** Absolute path to scripts/tts-speak.mjs. */
  scriptPath: string;
  /** Speech rate (>1 faster, <1 slower). Default 1.0. */
  speed?: number;
  /** Node executable to spawn. Default `process.execPath`. */
  nodeBin?: string;
  /** Injection seam for tests. */
  fsExists?: (path: string) => boolean;
  /** Injection seam for tests. Defaults to `node:child_process` spawn. */
  spawnFn?: typeof spawn;
}

/**
 * TTS engine that delegates synthesis to a per-utterance Node subprocess.
 *
 * The subprocess loads sherpa-onnx-node, synthesizes, plays via `afplay`,
 * and exits. This sidesteps Electron's "External buffers are not allowed"
 * rejection of sherpa's native Float32Array.
 *
 * Side-effect playback: audio plays inside the subprocess. `synthesize()`
 * resolves with an empty samples array as a marker that audio already played
 * (the calling `TtsService.drain()` skips the `play` IPC event in that case).
 */
export class SubprocessTtsEngine implements TtsEngine {
  private readonly voiceDir: string;
  private readonly scriptPath: string;
  private readonly speed: number;
  private readonly nodeBin: string;
  private readonly fsExists: (path: string) => boolean;
  private readonly spawnFn: typeof spawn;

  constructor(opts: SubprocessTtsEngineOptions) {
    this.voiceDir = opts.voiceDir;
    this.scriptPath = opts.scriptPath;
    this.speed = opts.speed ?? 1.0;
    // Default: vanilla Node from the user's system (NOT Electron's execPath —
    // Electron's V8 rejects sherpa's external Float32Array buffers).
    this.nodeBin = opts.nodeBin ?? findNodeBin();
    this.fsExists = opts.fsExists ?? existsSync;
    this.spawnFn = opts.spawnFn ?? spawn;
  }

  async synthesize(text: string, signal?: AbortSignal): Promise<TtsResult> {
    if (signal?.aborted) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }
    this.assertVoiceAvailable();

    const args = [
      this.scriptPath,
      '--voice-dir', this.voiceDir,
      '--text', text,
      '--rate', String(this.speed),
    ];

    return new Promise<TtsResult>((resolve, reject) => {
      const child: ChildProcess = this.spawnFn(this.nodeBin, args, {
        stdio: ['ignore', 'ignore', 'pipe'],
      });
      let stderr = '';
      let aborted = false;

      const onAbort = () => {
        aborted = true;
        if (!child.killed) {
          try { child.kill('SIGTERM'); } catch { /* ignore */ }
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      child.stderr?.on('data', (chunk: Buffer | string) => {
        stderr += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      });

      child.on('error', err => {
        signal?.removeEventListener('abort', onAbort);
        reject(err);
      });

      child.on('exit', (code, sigName) => {
        signal?.removeEventListener('abort', onAbort);
        if (aborted || sigName === 'SIGTERM' || sigName === 'SIGINT') {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
          return;
        }
        if (code === 0) {
          // Empty samples array signals to TtsService that audio already played
          // in the subprocess; no `play` IPC event should be emitted.
          resolve({ samples: new Float32Array(0), sampleRate: 22050 });
          return;
        }
        const detail = stderr.trim() || `exit code ${code}`;
        reject(new Error(`tts subprocess failed: ${detail}`));
      });
    });
  }

  private assertVoiceAvailable(): void {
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
  }
}

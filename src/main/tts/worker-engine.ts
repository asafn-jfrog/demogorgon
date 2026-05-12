import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface, type Interface as ReadlineInterface } from 'node:readline';
import type { TtsEngine, TtsResult } from './engine';
import { findNodeBin } from './node-bin';

export interface WorkerTtsEngineOptions {
  /** Directory containing model.onnx, tokens.txt, config.json, espeak-ng-data/. */
  voiceDir: string;
  /** Absolute path to scripts/tts-worker.mjs. */
  scriptPath: string;
  /** Default speech rate (>1 faster, <1 slower). Default 1.0. */
  speed?: number;
  /** Vanilla Node binary. Defaults to findNodeBin() lookup. */
  nodeBin?: string;
  /** Injection seam for tests. Defaults to node:child_process spawn. */
  spawnFn?: typeof spawn;
  /** Forwarded to the controller as a SystemEvent when the worker emits `{kind:"log"}`. */
  sendLog?: (channel: string, payload: unknown) => void;
}

interface InflightSlot {
  id: number;
  resolve: (r: TtsResult) => void;
  reject: (err: Error) => void;
  signal?: AbortSignal;
  abortListener?: () => void;
}

const PLAYED_EXTERNALLY_SAMPLE_RATE = 22050;

export class WorkerTtsEngine implements TtsEngine {
  private readonly voiceDir: string;
  private readonly scriptPath: string;
  private readonly speed: number;
  private readonly nodeBin: string;
  private readonly spawnFn: typeof spawn;
  private readonly sendLog?: (channel: string, payload: unknown) => void;

  private worker: ChildProcess | null = null;
  private workerReady: Promise<void> | null = null;
  private readline: ReadlineInterface | null = null;
  private stderrBuf = '';
  private inflight: InflightSlot | null = null;
  private synthChain: Promise<unknown> = Promise.resolve();
  private nextId = 0;
  private disposed = false;
  private disposePromise: Promise<void> | null = null;

  constructor(opts: WorkerTtsEngineOptions) {
    this.voiceDir = opts.voiceDir;
    this.scriptPath = opts.scriptPath;
    this.speed = opts.speed ?? 1.0;
    this.nodeBin = opts.nodeBin ?? findNodeBin();
    this.spawnFn = opts.spawnFn ?? spawn;
    this.sendLog = opts.sendLog;
  }

  async synthesize(text: string, signal?: AbortSignal): Promise<TtsResult> {
    if (this.disposed) throw new Error('disposed');
    if (signal?.aborted) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }
    await this.ensureWorker();
    // Serialize: each call waits for the previous synth to settle before
    // writing its synth line. Production has a single in-flight via TtsService,
    // but the chain makes the engine correct under concurrent callers too.
    const task = this.synthChain
      .catch(() => {})
      .then(() => this.runSingleSynth(text, signal));
    this.synthChain = task.catch(() => {});
    return task;
  }

  private runSingleSynth(text: string, signal?: AbortSignal): Promise<TtsResult> {
    if (this.disposed) return Promise.reject(new Error('disposed'));
    if (signal?.aborted) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      return Promise.reject(err);
    }
    const id = ++this.nextId;
    return new Promise<TtsResult>((resolve, reject) => {
      const abortListener = () => {
        if (this.inflight?.id !== id) return;   // already settled
        this.writeLine({ cmd: 'abort', id });
      };
      this.inflight = { id, resolve, reject, signal, abortListener };
      if (signal) {
        signal.addEventListener('abort', abortListener, { once: true });
      }
      this.writeLine({ cmd: 'synth', id, text, rate: this.speed });
    });
  }

  private ensureWorker(): Promise<void> {
    if (this.worker && this.workerReady) return this.workerReady;
    const child = this.spawnFn(this.nodeBin, [
      this.scriptPath,
      '--voice-dir', this.voiceDir,
    ], { stdio: ['pipe', 'pipe', 'pipe'] });
    this.worker = child;
    this.stderrBuf = '';
    this.readline = createInterface({ input: child.stdout! });
    this.workerReady = new Promise<void>((resolve, reject) => {
      const onReadyLine = (line: string) => {
        try {
          const msg = JSON.parse(line) as { kind?: string };
          if (msg.kind === 'ready') {
            this.readline!.off('line', onReadyLine);
            this.readline!.on('line', this.handleLine);
            resolve();
            return;
          }
        } catch {
          // ignore non-JSON pre-ready noise
        }
      };
      this.readline!.on('line', onReadyLine);
      child.stderr?.on('data', (chunk: Buffer | string) => {
        this.stderrBuf += typeof chunk === 'string' ? chunk : chunk.toString('utf8');
      });
      child.on('exit', () => {
        const stderr = this.stderrBuf.trim();
        this.worker = null;
        this.workerReady = null;
        this.readline?.close();
        this.readline = null;
        if (this.inflight) {
          const slot = this.inflight;
          this.inflight = null;
          slot.reject(new Error(`worker exited unexpectedly: ${stderr || 'no stderr'}`));
        } else {
          // Pre-ready exit: reject the workerReady promise.
          reject(new Error(stderr || 'worker exited before ready'));
        }
      });
    });
    return this.workerReady;
  }

  private handleLine = (line: string): void => {
    let msg: { kind?: string; id?: number; ok?: boolean; err?: string; level?: string; msg?: string };
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (msg.kind === 'done' && typeof msg.id === 'number') {
      if (!this.inflight || this.inflight.id !== msg.id) return;
      const slot = this.inflight;
      this.inflight = null;
      if (slot.signal && slot.abortListener) {
        slot.signal.removeEventListener('abort', slot.abortListener);
      }
      if (msg.ok) {
        slot.resolve({ samples: new Float32Array(0), sampleRate: PLAYED_EXTERNALLY_SAMPLE_RATE });
      } else {
        const err = new Error(msg.err ?? 'unknown synth error');
        if (msg.err === 'aborted') err.name = 'AbortError';
        slot.reject(err);
      }
      return;
    }
    if (msg.kind === 'log' && this.sendLog) {
      this.sendLog('controller:system-event', {
        text: `tts-worker: ${msg.msg ?? ''}`,
        level: 'tool',
      });
    }
  };

  private writeLine(obj: Record<string, unknown>): void {
    if (!this.worker || !this.worker.stdin) return;
    try {
      this.worker.stdin.write(JSON.stringify(obj) + '\n');
    } catch {
      /* worker stdin closed; exit handler will reject inflight */
    }
  }

  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise;
    this.disposePromise = this.runDispose();
    return this.disposePromise;
  }

  private async runDispose(): Promise<void> {
    this.disposed = true;

    if (this.inflight) {
      const slot = this.inflight;
      this.inflight = null;
      if (slot.signal && slot.abortListener) {
        slot.signal.removeEventListener('abort', slot.abortListener);
      }
      slot.reject(new Error('disposed'));
    }

    const worker = this.worker;
    if (!worker) return;

    this.writeLine({ cmd: 'quit' });

    await new Promise<void>(resolve => {
      let exited = false;
      const sigtermTimer = setTimeout(() => {
        if (!exited) {
          try { worker.kill('SIGTERM'); } catch { /* ignore */ }
        }
      }, 500);
      const sigkillTimer = setTimeout(() => {
        if (!exited) {
          try { worker.kill('SIGKILL'); } catch { /* ignore */ }
        }
      }, 1000);
      worker.once('exit', () => {
        exited = true;
        clearTimeout(sigtermTimer);
        clearTimeout(sigkillTimer);
        resolve();
      });
    });

    this.readline?.close();
    this.readline = null;
    this.worker = null;
    this.workerReady = null;
  }
}

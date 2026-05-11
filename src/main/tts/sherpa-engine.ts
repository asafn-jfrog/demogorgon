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
  generate(text: string, sid?: number, speed?: number): { samples: Float32Array; sampleRate: number };
  sampleRate: number;
}

export class SherpaTtsEngine implements TtsEngine {
  private tts: OfflineTtsLike | null = null;
  private initError: Error | null = null;
  private readonly voiceDir: string;
  private readonly speed: number;
  private readonly fsExists: (path: string) => boolean;

  constructor(opts: SherpaTtsEngineOptions) {
    this.voiceDir = opts.voiceDir;
    this.speed = opts.speed ?? 1.0;
    this.fsExists = opts.fsExists ?? existsSync;
  }

  async synthesize(text: string, signal?: AbortSignal): Promise<TtsResult> {
    if (signal?.aborted) {
      const err = new Error('aborted');
      err.name = 'AbortError';
      throw err;
    }
    if (!this.tts && !this.initError) {
      try {
        this.tts = await this.initTts();
      } catch (err) {
        this.initError = err as Error;
      }
    }
    if (this.initError) throw this.initError;

    const out = this.tts!.generate(text, 0, this.speed);
    return { samples: out.samples, sampleRate: out.sampleRate ?? this.tts!.sampleRate };
  }

  private async initTts(): Promise<OfflineTtsLike> {
    const model = join(this.voiceDir, 'model.onnx');
    const tokens = join(this.voiceDir, 'tokens.txt');
    const config = join(this.voiceDir, 'config.json');
    if (!this.fsExists(model) || !this.fsExists(tokens) || !this.fsExists(config)) {
      throw new Error(
        `TTS voice not found at ${this.voiceDir}. Run: pnpm setup-voice`,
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
        vits: { model, tokens, dataDir: this.voiceDir },
        debug: false,
        provider: 'cpu',
      },
      maxNumSentences: 1,
    });
  }
}

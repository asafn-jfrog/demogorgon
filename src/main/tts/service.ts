import type { TtsEngine, TtsResult } from './engine';

/**
 * Maximum number of utterances tracked at once (in-flight + pending).
 * When `speak()` would push us above this, the oldest pending item is dropped
 * to prevent unbounded memory growth if the agent rapid-fires narrate calls.
 */
const MAX_TRACKED_UTTERANCES = 8;

interface QueueItem {
  id: number;
  text: string;
}

export interface TtsServiceOptions {
  engine: TtsEngine;
  sendToNarration: (channel: string, payload: unknown) => void;
  sendToController: (channel: string, payload: unknown) => void;
  channelNarrationAudio?: string;
  channelSystemEvent?: string;
}

export class TtsService {
  private queue: QueueItem[] = [];
  private workerRunning = false;
  private engine: TtsEngine;
  private sendToNarration: TtsServiceOptions['sendToNarration'];
  private sendToController: TtsServiceOptions['sendToController'];
  private channelAudio: string;
  private channelSystemEvent: string;

  constructor(opts: TtsServiceOptions) {
    this.engine = opts.engine;
    this.sendToNarration = opts.sendToNarration;
    this.sendToController = opts.sendToController;
    this.channelAudio = opts.channelNarrationAudio ?? 'narration:audio';
    this.channelSystemEvent = opts.channelSystemEvent ?? 'controller:system-event';
  }

  speak(id: number, text: string): void {
    // Total tracked = pending queue + in-flight (1 if worker is running).
    const inFlight = this.workerRunning ? 1 : 0;
    if (this.queue.length + inFlight >= MAX_TRACKED_UTTERANCES) {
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

  private kickWorker(): void {
    if (this.workerRunning) return;
    this.workerRunning = true;
    void this.drain();
  }

  private async drain(): Promise<void> {
    try {
      while (this.queue.length > 0) {
        const item = this.queue.shift()!;
        let result: TtsResult;
        try {
          result = await this.engine.synthesize(item.text);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.sendToController(this.channelSystemEvent, {
            text: `tts: synth error for ${item.id}: ${msg}`,
            level: 'tool',
          });
          continue;
        }
        this.sendToNarration(this.channelAudio, {
          kind: 'play',
          id: item.id,
          samples: result.samples,
          sampleRate: result.sampleRate,
        });
      }
    } finally {
      this.workerRunning = false;
    }
  }
}

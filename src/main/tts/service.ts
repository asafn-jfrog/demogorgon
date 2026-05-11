import type { TtsEngine, TtsResult } from './engine';

/**
 * Maximum number of utterances tracked by the service, counting the in-flight
 * synth and the pending queue together. When a new `speak()` arrives and we
 * already hold this many, the oldest pending utterance is dropped (the
 * in-flight one keeps running).
 */
const QUEUE_MAX = 8;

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
    if (this.queue.length + inFlight >= QUEUE_MAX) {
      // Drop oldest pending. The in-flight item is left alone so its audio
      // still plays — we only shed the unplayed backlog.
      const dropped = this.queue.shift();
      this.sendToController(this.channelSystemEvent, {
        text: `tts: dropped utterance ${dropped?.id} (queue full)`,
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
          this.sendToController(this.channelSystemEvent, {
            text: `tts: synth error for ${item.id}: ${(err as Error).message}`,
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

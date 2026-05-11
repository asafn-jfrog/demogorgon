export interface AudioQueueItem {
  id: number;
  samples: Float32Array;
  sampleRate: number;
}

interface ContextLike {
  state: AudioContextState;
  destination: AudioNode;
  createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer;
  createBufferSource(): AudioBufferSourceNode;
  resume(): Promise<void>;
}

export class AudioQueue {
  private pending: AudioQueueItem[] = [];
  private currentSource: AudioBufferSourceNode | null = null;
  private playing = false;
  private paused = false;

  constructor(private ctx: ContextLike) {}

  enqueue(item: AudioQueueItem): void {
    this.pending.push(item);
    if (!this.paused) this.advance();
  }

  pause(): void {
    this.paused = true;
    this.stopCurrent();
  }

  resume(): void {
    this.paused = false;
    void this.ctx.resume?.();
    this.advance();
  }

  clear(): void {
    this.pending = [];
    this.stopCurrent();
  }

  private stopCurrent(): void {
    if (!this.currentSource) return;
    try {
      this.currentSource.onended = null;
      this.currentSource.stop();
      this.currentSource.disconnect();
    } catch {
      // ignore if not started yet
    }
    this.currentSource = null;
    this.playing = false;
  }

  private advance(): void {
    if (this.playing) return;
    if (this.paused) return;
    const next = this.pending.shift();
    if (!next) return;

    if (this.ctx.state === 'suspended') void this.ctx.resume?.();

    const buffer = this.ctx.createBuffer(1, next.samples.length, next.sampleRate);
    // Some test stubs don't implement copyToChannel; fall back to getChannelData mutation.
    const anyBuf = buffer as unknown as {
      copyToChannel?: (data: Float32Array, ch: number) => void;
      getChannelData?: (ch: number) => Float32Array;
    };
    if (typeof anyBuf.copyToChannel === 'function') {
      anyBuf.copyToChannel(next.samples, 0);
    } else if (typeof anyBuf.getChannelData === 'function') {
      anyBuf.getChannelData(0).set(next.samples);
    }

    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.ctx.destination);
    src.onended = () => {
      this.playing = false;
      this.currentSource = null;
      if (!this.paused) this.advance();
    };
    src.start();
    this.currentSource = src;
    this.playing = true;
  }
}

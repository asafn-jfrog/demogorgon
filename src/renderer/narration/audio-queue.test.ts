import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AudioQueue } from './audio-queue';

interface FakeSource {
  buffer: any;
  onended: (() => void) | null;
  started: boolean;
  stopped: boolean;
  start: () => void;
  stop: () => void;
  connect: (_: any) => void;
  disconnect: () => void;
  finish: () => void;
}

function makeFakeContext() {
  const sources: FakeSource[] = [];
  const ctx = {
    state: 'running' as 'running' | 'suspended' | 'closed',
    destination: {},
    sampleRate: 22050,
    createBuffer: (channels: number, length: number, sr: number) => ({
      length, sampleRate: sr, numberOfChannels: channels,
      getChannelData: () => new Float32Array(length),
      copyToChannel: (_: Float32Array, _ch: number) => {},
    }),
    createBufferSource: () => {
      const src: FakeSource = {
        buffer: null,
        onended: null,
        started: false,
        stopped: false,
        start: () => { src.started = true; },
        stop: () => { src.stopped = true; },
        connect: () => {},
        disconnect: () => {},
        finish: () => { src.onended?.(); },
      };
      sources.push(src);
      return src;
    },
    resume: vi.fn(async () => { ctx.state = 'running'; }),
    suspend: vi.fn(async () => { ctx.state = 'suspended'; }),
  };
  return { ctx, sources };
}

let env: ReturnType<typeof makeFakeContext>;
beforeEach(() => { env = makeFakeContext(); });

describe('AudioQueue', () => {
  it('plays enqueued buffers serially in order', () => {
    const q = new AudioQueue(env.ctx as any);
    q.enqueue({ id: 1, samples: new Float32Array(100), sampleRate: 22050 });
    q.enqueue({ id: 2, samples: new Float32Array(100), sampleRate: 22050 });
    q.enqueue({ id: 3, samples: new Float32Array(100), sampleRate: 22050 });

    // first started immediately, others wait
    expect(env.sources[0]!.started).toBe(true);
    expect(env.sources[1]).toBeUndefined();

    env.sources[0]!.finish();
    expect(env.sources[1]!.started).toBe(true);
    env.sources[1]!.finish();
    expect(env.sources[2]!.started).toBe(true);
  });

  it('pause stops the current source and skips it on resume', () => {
    const q = new AudioQueue(env.ctx as any);
    q.enqueue({ id: 1, samples: new Float32Array(100), sampleRate: 22050 });
    q.enqueue({ id: 2, samples: new Float32Array(100), sampleRate: 22050 });

    expect(env.sources[0]!.started).toBe(true);
    q.pause();
    expect(env.sources[0]!.stopped).toBe(true);

    q.resume();
    // next source (id 2) starts; the cut-off one is not restarted
    expect(env.sources[1]!.started).toBe(true);
    expect(env.sources.length).toBe(2);

    // Item 1 (cut off by pause) is NOT restarted on resume — only item 2 plays.
    expect(env.sources[0]!.started).toBe(true); // it started before pause
    expect(env.sources[0]!.stopped).toBe(true); // it was stopped by pause
    // Crucially, no additional source for item 1 is created.
    expect(env.sources.length).toBe(2);
  });

  it('clear empties pending queue and stops current', () => {
    const q = new AudioQueue(env.ctx as any);
    q.enqueue({ id: 1, samples: new Float32Array(100), sampleRate: 22050 });
    q.enqueue({ id: 2, samples: new Float32Array(100), sampleRate: 22050 });
    q.clear();
    expect(env.sources[0]!.stopped).toBe(true);
    // finishing the stopped source must not advance to a new source
    env.sources[0]!.finish();
    expect(env.sources.length).toBe(1);
  });
});

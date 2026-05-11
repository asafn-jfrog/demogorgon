import { describe, it, expect, vi, beforeEach } from 'vitest';

const generateMock = vi.fn();

vi.mock('sherpa-onnx-node', () => ({
  default: {
    OfflineTts: vi.fn().mockImplementation(() => ({
      generate: generateMock,
      sampleRate: 22050,
    })),
  },
  OfflineTts: vi.fn().mockImplementation(() => ({
    generate: generateMock,
    sampleRate: 22050,
  })),
}));

beforeEach(() => {
  generateMock.mockReset();
});

import { SherpaTtsEngine } from './sherpa-engine';

const VOICE_DIR = '/tmp/fake-voice';

describe('SherpaTtsEngine', () => {
  it('maps sherpa output to TtsResult and lazily constructs the TTS instance', async () => {
    generateMock.mockReturnValue({
      samples: new Float32Array([0.1, 0.2, 0.3]),
      sampleRate: 22050,
    });
    const engine = new SherpaTtsEngine({ voiceDir: VOICE_DIR, fsExists: () => true });

    const r1 = await engine.synthesize('hello');
    const r2 = await engine.synthesize('world');

    expect(r1.samples).toEqual(new Float32Array([0.1, 0.2, 0.3]));
    expect(r1.sampleRate).toBe(22050);
    expect(r2.samples).toEqual(new Float32Array([0.1, 0.2, 0.3]));
    expect(generateMock).toHaveBeenCalledTimes(2);
  });

  it('rejects with AbortError when the signal is pre-aborted', async () => {
    generateMock.mockReturnValue({ samples: new Float32Array(0), sampleRate: 22050 });
    const engine = new SherpaTtsEngine({ voiceDir: VOICE_DIR, fsExists: () => true });
    const ac = new AbortController();
    ac.abort();
    await expect(engine.synthesize('x', ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(generateMock).not.toHaveBeenCalled();
  });

  it('throws a descriptive error when voice files are missing', async () => {
    const engine = new SherpaTtsEngine({ voiceDir: VOICE_DIR, fsExists: () => false });
    await expect(engine.synthesize('x')).rejects.toThrow(/TTS voice not found/);
  });
});

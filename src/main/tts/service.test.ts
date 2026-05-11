import { describe, it, expect } from 'vitest';
import { TtsService } from './service';
import { FakeTtsEngine } from './fake-engine';

type RecordedEvent = { channel: string; payload: Record<string, unknown> };

function makeSends() {
  const narration: RecordedEvent[] = [];
  const controller: RecordedEvent[] = [];
  return {
    narration,
    controller,
    sendToNarration: (channel: string, payload: unknown) =>
      narration.push({ channel, payload: (payload ?? {}) as Record<string, unknown> }),
    sendToController: (channel: string, payload: unknown) =>
      controller.push({ channel, payload: (payload ?? {}) as Record<string, unknown> }),
  };
}

async function flush(ms = 5) {
  await new Promise(r => setTimeout(r, ms));
}

describe('TtsService — happy path', () => {
  it('serializes synthesis and emits NarrationAudio:play in order', async () => {
    const engine = new FakeTtsEngine({ delayMs: 10 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });

    svc.speak(1, 'hello');
    svc.speak(2, 'world');
    svc.speak(3, 'again');

    await flush(60);

    const playEvents = sends.narration.filter(e => e.payload['kind'] === 'play');
    expect(playEvents.map(e => e.payload['id'])).toEqual([1, 2, 3]);
    expect(engine.calls).toEqual(['hello', 'world', 'again']);
  });

  it('drops the oldest pending utterance when queue exceeds 8', async () => {
    const engine = new FakeTtsEngine({ delayMs: 50 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    for (let i = 1; i <= 10; i++) svc.speak(i, `utt-${i}`);

    // give the worker enough time to drain
    await flush(700);

    const ids = sends.narration
      .filter(e => e.payload['kind'] === 'play')
      .map(e => e.payload['id']);

    // 1 is in-flight, then 9 pending must overflow → 2 oldest pending dropped (2,3)
    // remaining queued: 1, 4, 5, 6, 7, 8, 9, 10
    expect(ids).toEqual([1, 4, 5, 6, 7, 8, 9, 10]);
  });
});

describe('TtsService — synth error recovery', () => {
  it('logs a synth error and the worker continues with the next utterance', async () => {
    const sends = makeSends();
    // Engine that throws on the first call only.
    let callCount = 0;
    const engine = {
      synthesize: async (text: string) => {
        callCount += 1;
        if (callCount === 1) throw new Error('boom');
        return { samples: new Float32Array(text.length * 100), sampleRate: 22050 };
      },
    };
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });

    svc.speak(1, 'first');
    svc.speak(2, 'second');
    await flush(40);

    const playEvents = sends.narration.filter(e => e.payload['kind'] === 'play');
    expect(playEvents.map(e => e.payload['id'])).toEqual([2]);

    const errLogs = sends.controller.filter(
      e => typeof e.payload['text'] === 'string' && (e.payload['text'] as string).includes('synth error for 1'),
    );
    expect(errLogs).toHaveLength(1);
  });
});

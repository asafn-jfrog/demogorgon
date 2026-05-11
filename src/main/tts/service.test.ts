import { describe, it, expect, vi } from 'vitest';
import { TtsService } from './service';
import { FakeTtsEngine } from './fake-engine';

function makeSends() {
  const narration: Array<{ channel: string; payload: any }> = [];
  const controller: Array<{ channel: string; payload: any }> = [];
  return {
    narration,
    controller,
    sendToNarration: (channel: string, payload: unknown) =>
      narration.push({ channel, payload: payload as any }),
    sendToController: (channel: string, payload: unknown) =>
      controller.push({ channel, payload: payload as any }),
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

    const playEvents = sends.narration.filter(e => e.payload?.kind === 'play');
    expect(playEvents.map(e => e.payload.id)).toEqual([1, 2, 3]);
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
      .filter(e => e.payload?.kind === 'play')
      .map(e => e.payload.id);

    // 1 is in-flight, then 9 pending must overflow → 2 oldest pending dropped (2,3)
    // remaining queued: 1, 4, 5, 6, 7, 8, 9, 10
    expect(ids).toEqual([1, 4, 5, 6, 7, 8, 9, 10]);
  });
});

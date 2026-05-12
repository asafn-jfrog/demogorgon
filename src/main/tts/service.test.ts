import { describe, it, expect, vi } from 'vitest';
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

    // Only enqueue 2 utterances (= MAX_TRACKED_UTTERANCES) so nothing is dropped.
    svc.speak(1, 'hello');
    svc.speak(2, 'world');

    await flush(60);

    const playEvents = sends.narration.filter(e => e.payload['kind'] === 'play');
    expect(playEvents.map(e => e.payload['id'])).toEqual([1, 2]);
    expect(engine.calls).toEqual(['hello', 'world']);
  });

  it('drops the oldest pending utterance when queue exceeds 2', async () => {
    const engine = new FakeTtsEngine({ delayMs: 50 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    for (let i = 1; i <= 4; i++) svc.speak(i, `utt-${i}`);

    // give the worker enough time to drain
    await flush(200);

    const ids = sends.narration
      .filter(e => e.payload['kind'] === 'play')
      .map(e => e.payload['id']);

    // 1 is in-flight (MAX=2), speak(2) fills the pending slot, speak(3) drops 2,
    // speak(4) drops 3. Remaining: in-flight=1, pending=[4].
    expect(ids).toEqual([1, 4]);
  });
});

describe('TtsService — synth error recovery', () => {
  it('logs a synth error and the worker continues with the next utterance', async () => {
    const sends = makeSends();
    // Engine that throws on the second call only (so firstCallSucceeded=true
    // and the service doesn't auto-disable).
    // With MAX_TRACKED_UTTERANCES=2: speak(1)→in-flight, speak(2)→pending,
    // speak(3)→drops id=2. Engine sees calls for id=1 (ok) then id=3 (throws).
    let callCount = 0;
    const engine = {
      synthesize: async (text: string) => {
        callCount += 1;
        if (callCount === 2) throw new Error('boom');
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
    svc.speak(3, 'third');
    await flush(40);

    // id=2 was dropped (queue full); engine called for id=1 (ok) and id=3 (throws).
    // Only id=1 produces a play event; id=3 logs a synth error.
    const playEvents = sends.narration.filter(e => e.payload['kind'] === 'play');
    expect(playEvents.map(e => e.payload['id'])).toEqual([1]);

    const errLogs = sends.controller.filter(
      e => typeof e.payload['text'] === 'string' && (e.payload['text'] as string).includes('synth error for 3'),
    );
    expect(errLogs).toHaveLength(1);
  });
});

describe('TtsService — pause / resume / stop', () => {
  it('pause aborts in-flight synth and freezes the queue', async () => {
    const engine = new FakeTtsEngine({ delayMs: 80 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    svc.speak(1, 'one');
    svc.speak(2, 'two');
    await flush(20);
    svc.pause();
    await flush(120);

    const playEvents = sends.narration.filter(e => e.payload['kind'] === 'play');
    expect(playEvents).toHaveLength(0);
    const pauseEvents = sends.narration.filter(e => e.payload['kind'] === 'pause');
    expect(pauseEvents).toHaveLength(1);
  });

  it('resume drains the pending queue, skipping the cut-off in-flight item', async () => {
    const engine = new FakeTtsEngine({ delayMs: 30 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    svc.speak(1, 'one');
    svc.speak(2, 'two');
    await flush(5);          // worker has picked up 1, still synthesizing
    svc.pause();
    await flush(40);
    svc.resume();
    await flush(80);

    const ids = sends.narration
      .filter(e => e.payload['kind'] === 'play')
      .map(e => e.payload['id']);
    expect(ids).toEqual([2]); // 1 was cut off and is NOT replayed
    const resumeEvents = sends.narration.filter(e => e.payload['kind'] === 'resume');
    expect(resumeEvents).toHaveLength(1);
  });

  it('stop aborts in-flight and flushes the queue', async () => {
    const engine = new FakeTtsEngine({ delayMs: 50 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    svc.speak(1, 'a');
    svc.speak(2, 'b');
    svc.speak(3, 'c');
    await flush(10);
    svc.stop();
    await flush(120);

    const playEvents = sends.narration.filter(e => e.payload['kind'] === 'play');
    expect(playEvents).toHaveLength(0);
    const stopEvents = sends.narration.filter(e => e.payload['kind'] === 'stop');
    expect(stopEvents).toHaveLength(1);
  });

  it('pause-during-synth holds the resolved PCM and emits it on resume', async () => {
    const engine = new FakeTtsEngine({ delayMs: 20 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
      holdOnPauseRace: true,
    });
    svc.speak(1, 'one');
    // pause just before synth resolves, after engine call started
    setTimeout(() => svc.pause(), 18);
    await flush(40);

    let playEvents = sends.narration.filter(e => e.payload['kind'] === 'play');
    expect(playEvents).toHaveLength(0); // held

    svc.resume();
    await flush(20);

    playEvents = sends.narration.filter(e => e.payload['kind'] === 'play');
    expect(playEvents.map(e => e.payload['id'])).toEqual([1]); // emitted on resume
  });
});

describe('TtsService — disabled state', () => {
  it('disables itself when engine throws on first call and emits one warn', async () => {
    const engine = new FakeTtsEngine({ throwOnFirstSynthesize: true });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });

    svc.speak(1, 'hi');
    svc.speak(2, 'there');
    await flush(20);

    // first call failed → disabled. Second speak() is a no-op.
    const playEvents = sends.narration.filter(e => e.payload['kind'] === 'play');
    expect(playEvents).toHaveLength(0);
    const warns = sends.controller.filter(
      e => typeof e.payload['text'] === 'string' && (e.payload['text'] as string).includes('TTS disabled'),
    );
    expect(warns).toHaveLength(1);
    expect(engine.calls).toHaveLength(0);
  });

  it('disable() programmatic call silences subsequent speak()', async () => {
    const engine = new FakeTtsEngine({ delayMs: 5 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    svc.disable('test');
    svc.speak(1, 'hi');
    await flush(20);
    const playEvents = sends.narration.filter(e => e.payload['kind'] === 'play');
    expect(playEvents).toHaveLength(0);
    expect(engine.calls).toHaveLength(0);
  });

  it('disable() during an in-flight synth aborts it and emits no further play events', async () => {
    const engine = new FakeTtsEngine({ delayMs: 50 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });

    svc.speak(1, 'a');
    svc.speak(2, 'b');
    await flush(10);            // worker has picked up 1, still in synth
    svc.disable('mid-flight');
    await flush(80);

    const playEvents = sends.narration.filter(e => e.payload['kind'] === 'play');
    expect(playEvents).toHaveLength(0);

    const warns = sends.controller.filter(
      e => typeof e.payload['text'] === 'string' && (e.payload['text'] as string).includes('TTS disabled: mid-flight'),
    );
    expect(warns).toHaveLength(1);
  });
});

describe('TtsService — reset for second demo run', () => {
  it('allows speak() to succeed after stop() + reset()', async () => {
    const engine = new FakeTtsEngine({ delayMs: 5 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });

    svc.speak(1, 'first run');
    await flush(20);
    svc.stop();
    await flush(20);

    // Confirm we are silenced
    let plays = sends.narration.filter(e => e.payload['kind'] === 'play');
    expect(plays.map(e => e.payload['id'])).toEqual([1]); // only the first run's play

    svc.reset();
    svc.speak(2, 'second run');
    await flush(20);

    plays = sends.narration.filter(e => e.payload['kind'] === 'play');
    expect(plays.map(e => e.payload['id'])).toEqual([1, 2]); // second run's play emitted
  });

  it('reset() is a no-op when disabled', async () => {
    const engine = new FakeTtsEngine({ delayMs: 5 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    svc.disable('test');
    svc.reset();
    svc.speak(1, 'after reset');
    await flush(20);
    const plays = sends.narration.filter(e => e.payload['kind'] === 'play');
    expect(plays).toHaveLength(0);
  });
});

describe('TtsService — dispose', () => {
  it('calls engine.dispose() when the engine implements it', async () => {
    const dispose = vi.fn().mockResolvedValue(undefined);
    const engine = new FakeTtsEngine({ delayMs: 0 });
    (engine as unknown as { dispose: () => Promise<void> }).dispose = dispose;
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    await svc.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('is a no-op when the engine does not implement dispose', async () => {
    const engine = new FakeTtsEngine({ delayMs: 0 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    await expect(svc.dispose()).resolves.toBeUndefined();
  });

  it('is idempotent — second call does not re-invoke engine.dispose', async () => {
    const dispose = vi.fn().mockResolvedValue(undefined);
    const engine = new FakeTtsEngine({ delayMs: 0 });
    (engine as unknown as { dispose: () => Promise<void> }).dispose = dispose;
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    await svc.dispose();
    await svc.dispose();
    expect(dispose).toHaveBeenCalledTimes(1);
  });
});

describe('TtsService — whenIdle', () => {
  it('resolves immediately when nothing has been queued', async () => {
    const engine = new FakeTtsEngine({ delayMs: 10 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    // Hard-fail if this hangs: race against a 50ms timeout.
    let resolved = false;
    await Promise.race([
      svc.whenIdle().then(() => { resolved = true; }),
      new Promise(r => setTimeout(r, 50)),
    ]);
    expect(resolved).toBe(true);
  });

  it('resolves only after the queued items finish synthesizing', async () => {
    const engine = new FakeTtsEngine({ delayMs: 25 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    svc.speak(1, 'one');
    svc.speak(2, 'two');
    // Probe before drain: should NOT be resolved yet.
    let resolvedEarly = false;
    const idle = svc.whenIdle().then(() => { resolvedEarly = true; });
    await flush(10);
    expect(resolvedEarly).toBe(false);
    // Wait for actual drain (2 items × 25ms each ≈ 50ms).
    await idle;
    expect(resolvedEarly).toBe(true);
    const playEvents = sends.narration.filter(e => e.payload['kind'] === 'play');
    expect(playEvents.map(e => e.payload['id'])).toEqual([1, 2]);
  });

  it('does NOT resolve while paused with items still queued', async () => {
    const engine = new FakeTtsEngine({ delayMs: 30 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    svc.speak(1, 'one');
    svc.speak(2, 'two');
    await flush(5); // worker picks up id=1, id=2 is pending
    svc.pause();    // aborts in-flight, queue still has [2]
    await flush(40);

    let resolved = false;
    void svc.whenIdle().then(() => { resolved = true; });
    await flush(50);
    expect(resolved).toBe(false);

    // Resume drains the pending item; whenIdle should resolve.
    svc.resume();
    await flush(80);
    expect(resolved).toBe(true);
  });

  it('resolves on stop() even with items still in the queue', async () => {
    const engine = new FakeTtsEngine({ delayMs: 60 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    svc.speak(1, 'a');
    svc.speak(2, 'b');
    await flush(10);
    let resolved = false;
    void svc.whenIdle().then(() => { resolved = true; });
    svc.stop();
    await flush(80);
    expect(resolved).toBe(true);
  });

  it('multiple concurrent waiters all resolve on drain', async () => {
    const engine = new FakeTtsEngine({ delayMs: 20 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    svc.speak(1, 'one');
    const results: string[] = [];
    const a = svc.whenIdle().then(() => results.push('a'));
    const b = svc.whenIdle().then(() => results.push('b'));
    const c = svc.whenIdle().then(() => results.push('c'));
    await Promise.all([a, b, c]);
    expect(results.sort()).toEqual(['a', 'b', 'c']);
  });

  it('resolves when speak → drain → whenIdle (waiter registered post-drain)', async () => {
    const engine = new FakeTtsEngine({ delayMs: 15 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    svc.speak(1, 'one');
    await flush(40);
    let resolved = false;
    await Promise.race([
      svc.whenIdle().then(() => { resolved = true; }),
      new Promise(r => setTimeout(r, 50)),
    ]);
    expect(resolved).toBe(true);
  });

  it('reset() resolves waiters that were waiting through a pause with a non-empty queue', async () => {
    const engine = new FakeTtsEngine({ delayMs: 200 });
    const sends = makeSends();
    const svc = new TtsService({
      engine,
      sendToNarration: sends.sendToNarration,
      sendToController: sends.sendToController,
    });
    // Two items: worker picks up id=1, id=2 stays in pending queue. After
    // pause(), the abort exits drain() but the queue still holds [id=2], so
    // isIdle() is false and waiters legitimately stay pending.
    svc.speak(1, 'a');
    svc.speak(2, 'b');
    await flush(5);
    svc.pause();
    await flush(20);

    let resolved = false;
    void svc.whenIdle().then(() => { resolved = true; });
    await flush(20);
    expect(resolved).toBe(false); // paused with pending work, no drain has fired

    svc.reset(); // clears queue → isIdle becomes true → resolveIdleWaiters
    await flush(20);
    expect(resolved).toBe(true);
  });
});

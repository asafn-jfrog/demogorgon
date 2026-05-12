import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { WorkerTtsEngine } from './worker-engine';

const VOICE_DIR = '/tmp/fake-voice';
const SCRIPT_PATH = '/tmp/fake-tts-worker.mjs';

interface FakeChild extends EventEmitter {
  stdin: { write: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn>; destroyed: boolean };
  stdout: PassThrough;
  stderr: PassThrough;
  killed: boolean;
  kill: (sig?: NodeJS.Signals) => boolean;
}

function makeFakeChild(): FakeChild {
  const ee = new EventEmitter() as FakeChild;
  ee.stdin = {
    write: vi.fn().mockReturnValue(true),
    end: vi.fn(),
    destroyed: false,
  };
  ee.stdout = new PassThrough();
  ee.stderr = new PassThrough();
  ee.killed = false;
  ee.kill = (_sig?: NodeJS.Signals) => {
    ee.killed = true;
    return true;
  };
  return ee;
}

function makeSpawnFn(child: FakeChild) {
  return vi.fn().mockReturnValue(child);
}

describe('WorkerTtsEngine', () => {
  it('does not spawn at construction; spawns lazily on first synthesize()', async () => {
    const child = makeFakeChild();
    const spawnFn = makeSpawnFn(child);
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: spawnFn as any,
    });

    expect(spawnFn).not.toHaveBeenCalled();

    const p = engine.synthesize('hello');
    setImmediate(() => {
      child.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    });
    // Let ensureWorker resolve and runSingleSynth queue its inflight slot
    // before delivering the done line.
    await new Promise(r => setTimeout(r, 5));
    child.stdout.write('{"kind":"done","id":1,"ok":true}\n');
    await p;

    expect(spawnFn).toHaveBeenCalledTimes(1);
    const [bin, args] = spawnFn.mock.calls[0]!;
    expect(bin).toBe('/usr/bin/node');
    expect(args).toContain(SCRIPT_PATH);
    expect(args).toContain('--voice-dir');
    expect(args).toContain(VOICE_DIR);
  });

  it('synthesize() does not resolve until the worker emits {kind:"ready"}', async () => {
    const child = makeFakeChild();
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: makeSpawnFn(child) as any,
    });

    const p = engine.synthesize('hi');
    // No READY yet — synth line should NOT have been written.
    await new Promise(r => setImmediate(r));
    expect(child.stdin.write).not.toHaveBeenCalled();

    // Send READY.
    child.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    // Let the synth-chain microtask + writeLine fire.
    await new Promise(r => setTimeout(r, 5));
    expect(child.stdin.write).toHaveBeenCalledTimes(1);
    const firstWrite = (child.stdin.write.mock.calls[0]![0] as string);
    expect(firstWrite).toMatch(/"cmd":"synth"/);

    child.stdout.write('{"kind":"done","id":1,"ok":true}\n');
    const result = await p;
    expect(result.samples.length).toBe(0);
    expect(result.sampleRate).toBe(22050);
  });

  it('rejects the first synth with buffered stderr when worker exits before READY', async () => {
    const child = makeFakeChild();
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: makeSpawnFn(child) as any,
    });

    const p = engine.synthesize('hi');
    setImmediate(() => {
      child.stderr.write('tts-worker: sherpa module not found\n');
      child.emit('exit', 1, null);
    });
    await expect(p).rejects.toThrow(/sherpa module not found/);
  });

  it('writes a synth command with id/text/rate and resolves on {ok:true}', async () => {
    const child = makeFakeChild();
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      speed: 1.3,
      nodeBin: '/usr/bin/node',
      spawnFn: makeSpawnFn(child) as any,
    });

    const p = engine.synthesize('hello world');
    setImmediate(() => {
      child.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    });
    // wait for synth line to flush, then send DONE
    await new Promise(r => setTimeout(r, 5));
    child.stdout.write('{"kind":"done","id":1,"ok":true}\n');
    const result = await p;

    const writtenLines = child.stdin.write.mock.calls.map(c => c[0] as string);
    const synthLine = writtenLines.find(l => l.includes('"cmd":"synth"'));
    expect(synthLine).toBeDefined();
    const parsed = JSON.parse(synthLine!);
    expect(parsed).toMatchObject({ cmd: 'synth', id: 1, text: 'hello world', rate: 1.3 });
    expect(result.samples.length).toBe(0);
  });

  it('rejects with a plain Error (not AbortError) on {ok:false, err:"<msg>"}', async () => {
    const child = makeFakeChild();
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: makeSpawnFn(child) as any,
    });

    const p = engine.synthesize('hi');
    setImmediate(() => {
      child.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    });
    await new Promise(r => setTimeout(r, 5));
    child.stdout.write('{"kind":"done","id":1,"ok":false,"err":"afplay crashed"}\n');

    await expect(p).rejects.toMatchObject({ message: 'afplay crashed' });
    await expect(p).rejects.not.toMatchObject({ name: 'AbortError' });
  });

  it('writes {cmd:"abort", id} on signal.abort() and rejects with AbortError', async () => {
    const child = makeFakeChild();
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: makeSpawnFn(child) as any,
    });
    const ac = new AbortController();
    const p = engine.synthesize('hi', ac.signal);
    setImmediate(() => {
      child.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    });
    await new Promise(r => setTimeout(r, 5));
    ac.abort();
    // The engine should have written an abort line.
    await new Promise(r => setImmediate(r));
    const writtenLines = child.stdin.write.mock.calls.map(c => c[0] as string);
    expect(writtenLines.some(l => l.includes('"cmd":"abort"') && l.includes('"id":1'))).toBe(true);

    // Worker reports back the aborted done line.
    child.stdout.write('{"kind":"done","id":1,"ok":false,"err":"aborted"}\n');
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('rejects immediately with AbortError when signal is pre-aborted, without spawning', async () => {
    const spawnFn = vi.fn();
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: spawnFn as any,
    });
    const ac = new AbortController();
    ac.abort();
    await expect(engine.synthesize('hi', ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(spawnFn).not.toHaveBeenCalled();
  });

  it('shares the ensureWorker promise across concurrent first calls — only one spawn', async () => {
    const child = makeFakeChild();
    const spawnFn = makeSpawnFn(child);
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: spawnFn as any,
    });

    const p1 = engine.synthesize('one');
    const p2 = engine.synthesize('two');
    expect(spawnFn).toHaveBeenCalledTimes(1);

    setImmediate(() => {
      child.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    });
    await new Promise(r => setTimeout(r, 5));
    child.stdout.write('{"kind":"done","id":1,"ok":true}\n');
    await p1;
    // Let the synth-chain advance: synthesize() wraps runSingleSynth behind
    // a few .then/.catch hops, so the second runSingleSynth (which sets
    // inflight = {id:2}) doesn't fire on the same microtask that resumed
    // from `await p1`. Settle the queue before delivering done id:2.
    await new Promise(r => setTimeout(r, 5));
    child.stdout.write('{"kind":"done","id":2,"ok":true}\n');
    await p2;

    expect(spawnFn).toHaveBeenCalledTimes(1);
  });

  it('rejects the in-flight synth with stderr when the worker exits unexpectedly', async () => {
    const child = makeFakeChild();
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: makeSpawnFn(child) as any,
    });
    const p = engine.synthesize('hi');
    setImmediate(() => {
      child.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    });
    await new Promise(r => setTimeout(r, 5));
    child.stderr.write('sherpa segfault\n');
    child.emit('exit', null, 'SIGSEGV');
    await expect(p).rejects.toThrow(/worker exited unexpectedly:.*sherpa segfault/);
  });

  it('respawns lazily on the next synthesize() after an unexpected exit', async () => {
    const firstChild = makeFakeChild();
    const secondChild = makeFakeChild();
    const spawnFn = vi.fn()
      .mockReturnValueOnce(firstChild)
      .mockReturnValueOnce(secondChild);
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: spawnFn as any,
    });

    const p1 = engine.synthesize('one');
    setImmediate(() => {
      firstChild.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    });
    await new Promise(r => setTimeout(r, 5));
    firstChild.emit('exit', null, 'SIGSEGV');
    await expect(p1).rejects.toThrow(/worker exited unexpectedly/);

    expect(spawnFn).toHaveBeenCalledTimes(1);

    const p2 = engine.synthesize('two');
    expect(spawnFn).toHaveBeenCalledTimes(2);
    setImmediate(() => {
      secondChild.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    });
    await new Promise(r => setTimeout(r, 5));
    secondChild.stdout.write('{"kind":"done","id":2,"ok":true}\n');
    await p2;
  });

  it('dispose() writes {cmd:"quit"}, escalates to SIGTERM after grace, idempotent, rejects inflight', async () => {
    const child = makeFakeChild();
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: makeSpawnFn(child) as any,
    });

    // Setup phase uses REAL timers (readline + stdin pipeline relies on Node I/O ticks).
    const p = engine.synthesize('hi');
    child.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    await new Promise(r => setTimeout(r, 5));     // let synth line flush

    // Switch to fake timers for the escalation timing.
    vi.useFakeTimers();
    try {
      const killSpy = vi.spyOn(child, 'kill');
      const disposeP = engine.dispose();

      // quit line was written synchronously inside dispose.
      const writtenLines = child.stdin.write.mock.calls.map(c => c[0] as string);
      expect(writtenLines.some(l => l.includes('"cmd":"quit"'))).toBe(true);

      // Inflight is rejected synchronously (await drains the microtask).
      await expect(p).rejects.toThrow(/disposed/);

      // Advance past the 500 ms grace; SIGTERM should fire.
      await vi.advanceTimersByTimeAsync(500);
      expect(killSpy).toHaveBeenCalledWith('SIGTERM');

      // Advance another 500 ms; SIGKILL.
      await vi.advanceTimersByTimeAsync(500);
      expect(killSpy).toHaveBeenCalledWith('SIGKILL');

      // Simulate worker exit so dispose() resolves.
      child.emit('exit', null, 'SIGKILL');
      await disposeP;

      // Idempotent second call.
      await expect(engine.dispose()).resolves.toBeUndefined();

      // Post-dispose synth throws.
      await expect(engine.synthesize('post')).rejects.toThrow(/disposed/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('dispose() is safe under concurrent callers — both await the same underlying work', async () => {
    const child = makeFakeChild();
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: makeSpawnFn(child) as any,
    });

    // Bring the worker up.
    const p = engine.synthesize('hi');
    child.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    await new Promise(r => setTimeout(r, 5));

    // Two simultaneous dispose calls.
    const d1 = engine.dispose();
    const d2 = engine.dispose();

    // Inflight rejects once.
    await expect(p).rejects.toThrow(/disposed/);

    // Worker exits, resolving the dispose work.
    setImmediate(() => child.emit('exit', null, 'SIGTERM'));
    await Promise.all([d1, d2]);

    // After both resolve, worker is cleared.
    // (No direct getter; assert that a follow-up synth rejects with /disposed/.)
    await expect(engine.synthesize('post')).rejects.toThrow(/disposed/);
  });

  it('forwards {kind:"log"} lines to sendLog as controller:system-event', async () => {
    const child = makeFakeChild();
    const sendLog = vi.fn();
    const engine = new WorkerTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      spawnFn: makeSpawnFn(child) as any,
      sendLog,
    });

    const p = engine.synthesize('hi');
    setImmediate(() => {
      child.stdout.write('{"kind":"ready","sampleRate":22050}\n');
    });
    await new Promise(r => setTimeout(r, 5));
    child.stdout.write('{"kind":"log","level":"warn","msg":"slow synth"}\n');
    child.stdout.write('{"kind":"done","id":1,"ok":true}\n');
    await p;

    expect(sendLog).toHaveBeenCalledWith('controller:system-event', expect.objectContaining({
      text: expect.stringContaining('slow synth'),
    }));
  });
});

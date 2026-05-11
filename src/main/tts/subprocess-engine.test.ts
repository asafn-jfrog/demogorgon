import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { SubprocessTtsEngine } from './subprocess-engine';

const VOICE_DIR = '/tmp/fake-voice';
const SCRIPT_PATH = '/tmp/fake-script.mjs';

interface FakeChild extends EventEmitter {
  stderr: EventEmitter;
  killed: boolean;
  kill: (sig?: string) => boolean;
}

function makeFakeChild(): FakeChild {
  const ee = new EventEmitter() as FakeChild;
  ee.stderr = new EventEmitter();
  ee.killed = false;
  ee.kill = (_sig?: string) => {
    ee.killed = true;
    return true;
  };
  return ee;
}

function makeSpawnFn(child: FakeChild) {
  return vi.fn().mockReturnValue(child);
}

describe('SubprocessTtsEngine', () => {
  it('spawns the worker with voice-dir, text, and rate args', async () => {
    const child = makeFakeChild();
    const spawnFn = makeSpawnFn(child);
    const engine = new SubprocessTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      speed: 1.25,
      nodeBin: '/usr/bin/node',
      fsExists: () => true,
      spawnFn: spawnFn as any,
    });

    const p = engine.synthesize('hello world');
    // Resolve subprocess cleanly so the promise settles before the test ends.
    setImmediate(() => child.emit('exit', 0, null));
    const result = await p;

    expect(spawnFn).toHaveBeenCalledTimes(1);
    const [bin, args] = spawnFn.mock.calls[0]!;
    expect(bin).toBe('/usr/bin/node');
    expect(args).toContain(SCRIPT_PATH);
    expect(args).toContain('--voice-dir');
    expect(args).toContain(VOICE_DIR);
    expect(args).toContain('--text');
    expect(args).toContain('hello world');
    expect(args).toContain('--rate');
    expect(args).toContain('1.25');
    // Empty samples marker — playback happened in the subprocess.
    expect(result.samples.length).toBe(0);
    expect(result.sampleRate).toBe(22050);
  });

  it('resolves with empty samples on clean exit (code 0)', async () => {
    const child = makeFakeChild();
    const engine = new SubprocessTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      fsExists: () => true,
      spawnFn: makeSpawnFn(child) as any,
    });
    const p = engine.synthesize('hi');
    setImmediate(() => child.emit('exit', 0, null));
    const result = await p;
    expect(result.samples).toBeInstanceOf(Float32Array);
    expect(result.samples.length).toBe(0);
  });

  it('rejects with stderr-bearing error on non-zero exit', async () => {
    const child = makeFakeChild();
    const engine = new SubprocessTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      fsExists: () => true,
      spawnFn: makeSpawnFn(child) as any,
    });
    const p = engine.synthesize('hi');
    setImmediate(() => {
      child.stderr.emit('data', Buffer.from('tts-speak: missing --voice-dir\n'));
      child.emit('exit', 1, null);
    });
    await expect(p).rejects.toThrow(/tts subprocess failed: tts-speak: missing --voice-dir/);
  });

  it('rejects with AbortError when signal is pre-aborted, without spawning', async () => {
    const spawnFn = vi.fn();
    const engine = new SubprocessTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      fsExists: () => true,
      spawnFn: spawnFn as any,
    });
    const ac = new AbortController();
    ac.abort();
    await expect(engine.synthesize('hi', ac.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(spawnFn).not.toHaveBeenCalled();
  });

  it('kills the subprocess and rejects with AbortError when signal aborts mid-flight', async () => {
    const child = makeFakeChild();
    const engine = new SubprocessTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      fsExists: () => true,
      spawnFn: makeSpawnFn(child) as any,
    });
    const ac = new AbortController();
    const p = engine.synthesize('hi', ac.signal);
    setImmediate(() => {
      ac.abort();
      // The engine's abort handler called child.kill('SIGTERM'); the subprocess
      // then exits with signal 'SIGTERM'.
      child.emit('exit', null, 'SIGTERM');
    });
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(child.killed).toBe(true);
  });

  it('throws "TTS voice not found" when required files are missing', async () => {
    const engine = new SubprocessTtsEngine({
      voiceDir: VOICE_DIR,
      scriptPath: SCRIPT_PATH,
      nodeBin: '/usr/bin/node',
      fsExists: () => false,
      spawnFn: vi.fn() as any,
    });
    await expect(engine.synthesize('hi')).rejects.toThrow(/TTS voice not found/);
  });
});

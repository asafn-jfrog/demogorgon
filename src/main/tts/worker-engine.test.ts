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
});

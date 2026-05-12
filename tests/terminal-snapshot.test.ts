import { describe, it, expect } from 'vitest';
import { TerminalController } from '../src/main/surfaces/terminal';

describe('TerminalController.captureTerminalSnapshot', () => {
  it('returns null when pty has not started', () => {
    const t = new TerminalController();
    expect(t.captureTerminalSnapshot()).toBeNull();
  });

  it('tail reflects recent ANSI-stripped data after ingest', () => {
    const t = new TerminalController();
    // Do NOT call t.start() — spawning a real shell is async and its prompt
    // would arrive on tailLines asynchronously, corrupting last_line. Instead,
    // manually set cols/rows and drive ingestForTest directly.
    (t as unknown as { cols: number }).cols = 80;
    (t as unknown as { rows: number }).rows = 24;
    // Inject synthetic pty data through the private path used by the real
    // node-pty onData handler. ingestForTest is a test seam added on the
    // controller; see implementation step.
    (t as unknown as { ingestForTest: (s: string) => void }).ingestForTest(
      '\x1b[32mhello\x1b[0m world\r\nsecond line',
    );
    const snap = t.captureTerminalSnapshot()!;
    expect(snap).not.toBeNull();
    expect(snap.tail).toContain('hello world');
    expect(snap.tail).toContain('second line');
    expect(snap.tail).not.toContain('\x1b');
    expect(snap.last_line).toBe('second line');
    expect(snap.cols).toBe(80);
    expect(snap.rows).toBe(24);
  });
});

import { describe, it, expect, vi } from 'vitest';
import { terminalTools } from '../src/main/mcp/tools/terminal';
import type { ToolContext } from '../src/main/mcp/context';
import { CHANNELS } from '../src/shared/ipc-contracts';

// Regression coverage for the wait_for_pattern echo short-circuit. When a
// runbook writes `echo INSPECTOR_READY` and waits for `INSPECTOR_READY`, the
// pty echoes the typed keystrokes back into the same buffer the matcher
// scans. Prior to the fix, the matcher fired at t≈0 on the echoed input
// instead of on the actual shell output, returning success while the shell
// was still running. Subsequent steps then queued behind the still-running
// prompt and timed out. The fix snapshots the buffer offset AFTER the write
// completes (plus a small echo-settle window) and scans only past-offset
// bytes.

const FAKE_SNAP = { surface: 'terminal', at: 1 };

interface FakeTerminal {
  write: ReturnType<typeof vi.fn>;
  addSink: ReturnType<typeof vi.fn>;
  emit: (chunk: string) => void;
}

function makeFakeTerminal(): FakeTerminal {
  const sinks = new Set<(chunk: string) => void>();
  return {
    write: vi.fn(),
    addSink: vi.fn((fn: (chunk: string) => void) => {
      sinks.add(fn);
      return () => sinks.delete(fn);
    }),
    emit(chunk: string) {
      for (const s of sinks) s(chunk);
    },
  };
}

function makeCtx(terminal: FakeTerminal): ToolContext {
  return {
    performer: { terminalType: vi.fn().mockResolvedValue({ aborted: false }) } as any,
    stateMachine: {} as any,
    browser: {} as any,
    terminal: terminal as any,
    screen: { snapshot: vi.fn().mockResolvedValue(FAKE_SNAP), expect: vi.fn() } as any,
    sendToController: vi.fn(),
    sendToViewport: vi.fn(),
    sendToNarration: vi.fn(),
    switchSurface: vi.fn(),
    CHANNELS: CHANNELS as unknown as Record<string, string>,
    sleep: (ms?: number) => new Promise(r => setTimeout(r, ms ?? 0)),
    tts: { speak: vi.fn(), pause: vi.fn(), resume: vi.fn(), stop: vi.fn(), disable: vi.fn(), warmup: vi.fn() } as any,
    nextUtteranceId: () => 1,
  };
}

describe('terminal wait_for_pattern echo short-circuit fix', () => {
  it('terminal_send_keys does NOT match the echoed input when the typed text contains the sentinel literally', async () => {
    const terminal = makeFakeTerminal();
    const ctx = makeCtx(terminal);
    const tools = terminalTools(ctx);
    const sendKeys = tools.find(t => t.name === 'terminal_send_keys')!;

    // Simulate the pty echoing the typed command back synchronously
    terminal.write.mockImplementation((keys: string) => {
      // Echo lands during the ECHO_SETTLE_MS settle window — must NOT match
      terminal.emit(keys);
    });

    // The pattern appears in the typed text literally. Without the offset
    // snapshot, the matcher would fire at t≈0 on the echo. With the fix,
    // the matcher waits for output post-echo.
    const wait = sendKeys.handler({
      keys: 'echo MY_DONE_SENTINEL\r',
      wait_for_pattern: 'MY_DONE_SENTINEL',
      timeout_ms: 1500,
    });

    // After the echo-settle window, emit the actual shell output of the
    // sentinel — THIS is what should fire the matcher.
    setTimeout(() => terminal.emit('MY_DONE_SENTINEL\r\n'), 200);

    const result = (await wait) as { ok: boolean; screen: unknown };
    expect(result.ok).toBe(true);
  });

  it('terminal_send_keys honors timeout_ms when output never arrives', async () => {
    const terminal = makeFakeTerminal();
    const ctx = makeCtx(terminal);
    const tools = terminalTools(ctx);
    const sendKeys = tools.find(t => t.name === 'terminal_send_keys')!;

    // The echo contains the sentinel literally, but no real output ever does.
    terminal.write.mockImplementation((keys: string) => {
      terminal.emit(keys);
    });

    const start = Date.now();
    await expect(
      sendKeys.handler({
        keys: 'echo NEVER_FROM_OUTPUT\r',
        wait_for_pattern: 'NEVER_FROM_OUTPUT',
        timeout_ms: 400,
      }),
    ).rejects.toThrow(/wait_for_pattern timed out/);
    const elapsed = Date.now() - start;
    // Should time out close to the configured 400ms, not return success on echo
    expect(elapsed).toBeGreaterThanOrEqual(350);
    expect(elapsed).toBeLessThan(900);
  });
});

import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

const IDLE_QUIET_MS = 200;
const IDLE_MAX_WAIT_MS = 5000;
const POLL_MS = 60;

/**
 * Resolves when `pattern` matches the buffer slice starting at `effectiveOffset`.
 *
 * `effectiveOffset` is (offset captured BEFORE the write) + (typed input
 * length). Bytes at or beyond that position in the buffer are guaranteed to
 * be command output, never echo of the typed sentinel. This is what prevents
 * wait_for_pattern from firing at t≈0 on the typed echo when the typed
 * command contains the sentinel literally (e.g. `echo CURL_DONE` should not
 * match the literal "CURL_DONE" in the echoed input — only the shell's
 * actual output of that echo). No slack is added: the pty may pad the echo
 * with a CRLF response to Enter (~2 bytes), but those bytes appear AFTER
 * the typed-input region and never contain the sentinel.
 *
 * Note: `buf.slice(N)` returns empty until N bytes have accumulated, so this
 * naturally waits for the echo region to fill in before scanning anything.
 */
async function waitForPatternAfterOffset(
  ctx: ToolContext,
  buf: string[],
  effectiveOffset: number,
  pattern: RegExp,
  timeoutMs: number,
  toolName: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new Error(`${toolName}: wait_for_pattern timed out`);
    }
    const joined = buf.join('');
    if (joined.length > effectiveOffset && pattern.test(joined.slice(effectiveOffset))) return;
    await ctx.sleep(Math.min(POLL_MS, remaining));
  }
}

export function terminalTools(ctx: ToolContext): ToolDefinition[] {
  return [
    {
      name: 'terminal_run',
      description: 'Run a shell command. Optionally wait for a regex pattern in output before returning.',
      inputSchema: z.object({
        command: z.string().min(1),
        wait_for_pattern: z.string().optional(),
        timeout_ms: z.number().int().min(100).max(120000).default(20000),
      }),
      handler: async ({ command, wait_for_pattern, timeout_ms }) => {
        const buf: string[] = [];
        let lastChunkAt = Date.now();
        const off = ctx.terminal.addSink(chunk => {
          buf.push(chunk);
          lastChunkAt = Date.now();
        });
        try {
          const idleDeadline = Date.now() + IDLE_MAX_WAIT_MS;
          while (Date.now() < idleDeadline) {
            if (Date.now() - lastChunkAt >= IDLE_QUIET_MS) break;
            await ctx.sleep(POLL_MS);
          }

          const preWriteOffset = buf.join('').length;
          const result = await ctx.performer.terminalType(command, true);
          if (result.aborted) {
            const screen = await ctx.screen.snapshot();
            return { ok: false, aborted: true, screen };
          }

          if (wait_for_pattern) {
            // Skip the typed-echo region: typed bytes + Enter (1 char).
            const effectiveOffset = preWriteOffset + command.length + 1;
            const pattern = new RegExp(wait_for_pattern);
            await waitForPatternAfterOffset(ctx, buf, effectiveOffset, pattern, timeout_ms, 'terminal_run');
          }

          ctx.sendToController(ctx.CHANNELS['SystemEvent']!, { text: `terminal_run(${command})`, level: 'tool' });
          const screen = await ctx.screen.snapshot();
          return { ok: true, screen };
        } finally {
          off();
        }
      },
    },
    {
      name: 'terminal_type',
      description: 'Type text into the active terminal (char-by-char). `with_enter: true` appends a carriage return.',
      inputSchema: z.object({ text: z.string(), with_enter: z.boolean().default(false) }),
      handler: async ({ text, with_enter }) => {
        const r = await ctx.performer.terminalType(text, with_enter);
        const screen = await ctx.screen.snapshot();
        return { ok: !r.aborted, aborted: r.aborted, screen };
      },
    },
    {
      name: 'terminal_send_keys',
      description: 'Send raw key sequences to the terminal (e.g. "\\u0003" for Ctrl-C). Optionally wait for a regex pattern in output before returning.',
      inputSchema: z.object({
        keys: z.string().min(1),
        wait_for_pattern: z.string().optional(),
        timeout_ms: z.number().int().min(100).max(120000).default(20000),
      }),
      handler: async ({ keys, wait_for_pattern, timeout_ms }) => {
        if (!wait_for_pattern) {
          ctx.terminal.write(keys);
          const screen = await ctx.screen.snapshot();
          return { ok: true, screen };
        }
        const buf: string[] = [];
        const off = ctx.terminal.addSink(chunk => buf.push(chunk));
        try {
          const preWriteOffset = buf.join('').length;
          ctx.terminal.write(keys);
          // Skip the typed-echo region: typed bytes (keys already includes any \r).
          const effectiveOffset = preWriteOffset + keys.length;
          const pattern = new RegExp(wait_for_pattern);
          await waitForPatternAfterOffset(ctx, buf, effectiveOffset, pattern, timeout_ms, 'terminal_send_keys');
          const screen = await ctx.screen.snapshot();
          return { ok: true, screen };
        } finally {
          off();
        }
      },
    },
  ];
}

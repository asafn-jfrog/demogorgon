import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

const IDLE_QUIET_MS = 200;
const IDLE_MAX_WAIT_MS = 5000;
const POLL_MS = 60;
// After the typed keystrokes are flushed, the pty echoes them back asynchronously.
// We snapshot the buffer offset for `wait_for_pattern` *after* this settle period
// so the matcher never fires on the echo of its own typed sentinel (e.g.
// `echo CURL_DONE` shouldn't match the literal text the user typed — only the
// shell's actual output should match).
const ECHO_SETTLE_MS = 120;

async function waitForPatternAfterOffset(
  ctx: ToolContext,
  buf: string[],
  startOffset: number,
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
    const slice = buf.join('').slice(startOffset);
    if (pattern.test(slice)) return;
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

          const result = await ctx.performer.terminalType(command, true);
          if (result.aborted) {
            const screen = await ctx.screen.snapshot();
            return { ok: false, aborted: true, screen };
          }

          if (wait_for_pattern) {
            await ctx.sleep(ECHO_SETTLE_MS);
            const startOffset = buf.join('').length;
            const pattern = new RegExp(wait_for_pattern);
            await waitForPatternAfterOffset(ctx, buf, startOffset, pattern, timeout_ms, 'terminal_run');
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
          ctx.terminal.write(keys);
          await ctx.sleep(ECHO_SETTLE_MS);
          const startOffset = buf.join('').length;
          const pattern = new RegExp(wait_for_pattern);
          await waitForPatternAfterOffset(ctx, buf, startOffset, pattern, timeout_ms, 'terminal_send_keys');
          const screen = await ctx.screen.snapshot();
          return { ok: true, screen };
        } finally {
          off();
        }
      },
    },
  ];
}

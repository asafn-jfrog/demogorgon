import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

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
        const result = await ctx.performer.terminalType(command, true);
        if (result.aborted) return { ok: false, aborted: true };
        if (wait_for_pattern) {
          await waitForPty(ctx, new RegExp(wait_for_pattern), timeout_ms);
        }
        ctx.sendToController(ctx.CHANNELS['SystemEvent']!, { text: `terminal_run(${command})`, level: 'tool' });
        return { ok: true };
      },
    },
    {
      name: 'terminal_type',
      description: 'Type text into the active terminal (char-by-char). `with_enter: true` appends a carriage return.',
      inputSchema: z.object({ text: z.string(), with_enter: z.boolean().default(false) }),
      handler: async ({ text, with_enter }) => {
        const r = await ctx.performer.terminalType(text, with_enter);
        return { ok: !r.aborted, aborted: r.aborted };
      },
    },
    {
      name: 'terminal_send_keys',
      description: 'Send raw key sequences to the terminal (e.g. "\\u0003" for Ctrl-C).',
      inputSchema: z.object({ keys: z.string().min(1) }),
      handler: async ({ keys }) => {
        ctx.terminal.write(keys);
        return { ok: true };
      },
    },
  ];
}

async function waitForPty(ctx: ToolContext, pattern: RegExp, timeoutMs: number): Promise<void> {
  const buf: string[] = [];
  const off = ctx.terminal.addSink((chunk: string) => buf.push(chunk));
  const start = Date.now();
  try {
    while (true) {
      if (pattern.test(buf.join(''))) return;
      if (Date.now() - start > timeoutMs) throw new Error('terminal_run: wait_for_pattern timed out');
      await ctx.sleep(60);
    }
  } finally {
    off();
  }
}

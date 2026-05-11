import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

export function pauseTool(ctx: ToolContext): ToolDefinition {
  return {
    name: 'pause',
    description: 'Pause for the given number of milliseconds (dramatic effect).',
    inputSchema: z.object({ ms: z.number().int().min(0).max(60000) }),
    handler: async ({ ms }) => {
      await ctx.sleep(ms);
      return { ok: true };
    },
  };
}

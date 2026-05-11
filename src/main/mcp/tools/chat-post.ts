import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

export function chatPostTool(ctx: ToolContext): ToolDefinition {
  return {
    name: 'chat_post',
    description: 'Post a message in the Controller chat panel (separate from on-viewport narration).',
    inputSchema: z.object({ text: z.string().min(1) }),
    handler: async ({ text }) => {
      ctx.sendToController(ctx.CHANNELS['ChatAgentText']!, { text });
      return { ok: true };
    },
  };
}

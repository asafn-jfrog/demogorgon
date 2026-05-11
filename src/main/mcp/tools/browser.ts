import { z } from 'zod';
import type { ToolContext } from '../context';
import type { ToolDefinition } from '../registry';

const ClickInputSchema = z.union([
  z.object({ selector: z.string().min(1) }),
  z.object({ text: z.string().min(1) }),
]);
type ClickInput = z.infer<typeof ClickInputSchema>;

export function browserTools(ctx: ToolContext): ToolDefinition[] {
  return [
    {
      name: 'browser_goto',
      description: 'Navigate the embedded browser to a URL.',
      inputSchema: z.object({ url: z.string().url() }),
      handler: async ({ url }) => {
        await ctx.browser.goto(url);
        await ctx.browser.injectCursorOverlay();
        ctx.sendToController(ctx.CHANNELS['SystemEvent']!, { text: `browser_goto(${url})`, level: 'tool' });
        return { ok: true };
      },
    },
    {
      name: 'browser_click',
      description: 'Click an element by CSS selector or visible text. The cursor tweens to the target first.',
      inputSchema: ClickInputSchema,
      handler: async (input: ClickInput) => {
        const target: { selector?: string; text?: string } = {};
        if ('selector' in input) target.selector = input.selector;
        else target.text = input.text;
        const result = await ctx.performer.browserClick(target);
        ctx.sendToController(ctx.CHANNELS['SystemEvent']!, {
          text: `browser_click(${'selector' in input ? input.selector : input.text})`,
          level: 'tool',
        });
        return { ok: !result.aborted, aborted: result.aborted };
      },
    },
    {
      name: 'browser_type',
      description: 'Focus an input by CSS selector and type text character-by-character.',
      inputSchema: z.object({ selector: z.string().min(1), text: z.string() }),
      handler: async ({ selector, text }) => {
        const r = await ctx.performer.browserType(selector, text);
        ctx.sendToController(ctx.CHANNELS['SystemEvent']!, {
          text: `browser_type(${selector}, …${text.length} chars)`,
          level: 'tool',
        });
        return { ok: !r.aborted, aborted: r.aborted };
      },
    },
    {
      name: 'browser_wait',
      description: 'Wait until a selector exists or text is visible on the page.',
      inputSchema: z.object({
        selector: z.string().optional(),
        text: z.string().optional(),
        timeout_ms: z.number().int().min(100).max(60000).default(10000),
      }),
      handler: async ({ selector, text, timeout_ms }) => {
        if (!selector && !text) throw new Error('browser_wait requires selector or text');
        const cond: { selector?: string; text?: string } = {};
        if (selector) cond.selector = selector;
        if (text) cond.text = text;
        await ctx.browser.waitFor(cond, timeout_ms);
        return { ok: true };
      },
    },
    {
      name: 'browser_screenshot',
      description: 'Capture the current viewport as a PNG (returns base64).',
      inputSchema: z.object({}),
      handler: async () => {
        const buf = await ctx.browser.screenshot();
        return { ok: true, png_base64: buf.toString('base64') };
      },
    },
    {
      name: 'browser_eval',
      description: 'Evaluate a JavaScript expression in the page and return the result.',
      inputSchema: z.object({ js: z.string().min(1) }),
      handler: async ({ js }) => {
        const wc = ctx.browser.getWebContents();
        if (!wc) throw new Error('Browser surface not attached');
        const value: unknown = await wc.executeJavaScript(js, true);
        return { ok: true, value };
      },
    },
  ];
}

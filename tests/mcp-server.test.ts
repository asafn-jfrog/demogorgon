import { describe, it, expect } from 'vitest';
import { ToolRegistry } from '../src/main/mcp/registry';
import { z } from 'zod';

describe('ToolRegistry', () => {
  it('registers a tool and exposes its schema', () => {
    const reg = new ToolRegistry();
    reg.register({
      name: 'narrate',
      description: 'Show a caption',
      inputSchema: z.object({ text: z.string() }),
      handler: async ({ text }) => ({ ok: true, text }),
    });
    expect(reg.list().map(t => t.name)).toEqual(['narrate']);
  });

  it('invokes a registered handler with validated input', async () => {
    const reg = new ToolRegistry();
    reg.register({
      name: 'echo',
      description: 'echo',
      inputSchema: z.object({ msg: z.string() }),
      handler: async ({ msg }) => ({ value: msg }),
    });
    const result = await reg.invoke('echo', { msg: 'hi' });
    expect(result).toEqual({ value: 'hi' });
  });

  it('rejects invalid input', async () => {
    const reg = new ToolRegistry();
    reg.register({
      name: 'echo',
      description: 'echo',
      inputSchema: z.object({ msg: z.string() }),
      handler: async ({ msg }) => ({ value: msg }),
    });
    await expect(reg.invoke('echo', { msg: 123 })).rejects.toThrow();
  });

  it('throws on unknown tool name', async () => {
    const reg = new ToolRegistry();
    await expect(reg.invoke('nope', {})).rejects.toThrow(/Unknown tool/);
  });
});

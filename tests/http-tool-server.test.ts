import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { z } from 'zod';
import { startHttpToolServer, type HttpToolServer } from '../src/main/agent/http-tool-server';
import { ToolRegistry } from '../src/main/mcp/registry';

const registry = new ToolRegistry();
registry.register({
  name: 'echo',
  description: 'echo back',
  inputSchema: z.object({ msg: z.string() }),
  handler: async ({ msg }) => ({ value: msg }),
});
registry.register({
  name: 'no_args',
  description: 'no args',
  inputSchema: z.object({}),
  handler: async () => ({ ok: true }),
});

let server: HttpToolServer;

async function post(path: string, body: string | undefined): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
  const text = await res.text();
  let parsed: unknown = text;
  try { parsed = JSON.parse(text); } catch { /* leave as string */ }
  return { status: res.status, body: parsed };
}

describe('HttpToolServer', () => {
  beforeAll(async () => { server = await startHttpToolServer(registry); });
  afterAll(async () => { await server.close(); });

  it('dispatches POST /tool/<name> with json args to the registry', async () => {
    const r = await post('/tool/echo', JSON.stringify({ msg: 'hi' }));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, result: { value: 'hi' } });
  });

  it('accepts empty body for tools without required args', async () => {
    const r = await post('/tool/no_args', '');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, result: { ok: true } });
  });

  it('returns 400 for malformed json body', async () => {
    const r = await post('/tool/echo', '{not json');
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ ok: false });
  });

  it('returns 400 for unknown tool name', async () => {
    const r = await post('/tool/does_not_exist', '{}');
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ ok: false, error: expect.stringMatching(/Unknown tool/) });
  });

  it('returns 400 when args fail schema validation', async () => {
    const r = await post('/tool/echo', JSON.stringify({ msg: 123 }));
    expect(r.status).toBe(400);
    expect(r.body).toMatchObject({ ok: false });
  });

  it('returns 404 for non-/tool paths', async () => {
    const r = await post('/wrong', '{}');
    expect(r.status).toBe(404);
    expect(r.body).toMatchObject({ ok: false });
  });
});

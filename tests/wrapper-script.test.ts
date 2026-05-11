import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { z } from 'zod';
import { startHttpToolServer, type HttpToolServer } from '../src/main/agent/http-tool-server';
import { ToolRegistry } from '../src/main/mcp/registry';
import { writeSession } from '../src/main/agent/session';
import { parseRunbook } from '../src/main/runbook/parser';

const exec = promisify(execFile);

const RUNBOOK = `---
id: t
title: Test
surface: terminal
---

## Step 1 — go
Hi.
`;

const registry = new ToolRegistry();
registry.register({
  name: 'echo',
  description: 'echo',
  inputSchema: z.object({ msg: z.string() }),
  handler: async ({ msg }) => ({ value: msg }),
});
registry.register({
  name: 'no_args',
  description: 'no args',
  inputSchema: z.object({}),
  handler: async () => ({ ok: true }),
});
registry.register({
  name: 'step_marker',
  description: 'step',
  inputSchema: z.object({ index: z.number(), total: z.number() }),
  handler: async ({ index, total }) => ({ ok: true, index, total }),
});

let server: HttpToolServer;
let sessionRoot: string;
let wrapperPath: string;

beforeAll(async () => {
  server = await startHttpToolServer(registry);
  sessionRoot = await mkdtemp(join(tmpdir(), 'humanoide-test-'));
  const session = await writeSession(sessionRoot, parseRunbook(RUNBOOK));
  wrapperPath = session.wrapperPath;
});

afterAll(async () => {
  await server.close();
  await rm(sessionRoot, { recursive: true, force: true });
});

async function runWrapper(...args: string[]): Promise<{ stdout: string; stderr: string; code: number | null }> {
  try {
    const { stdout, stderr } = await exec(wrapperPath, args, {
      env: { ...process.env, HUMANOIDE_PORT: String(server.port) },
    });
    return { stdout, stderr, code: 0 };
  } catch (err: unknown) {
    const e = err as { stdout?: string; stderr?: string; code?: number };
    return { stdout: e.stdout ?? '', stderr: e.stderr ?? '', code: e.code ?? null };
  }
}

describe('humanoide wrapper script', () => {
  it('round-trips a JSON arg payload through the HTTP server', async () => {
    const r = await runWrapper('echo', '{"msg":"hello"}');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ ok: true, result: { value: 'hello' } });
  });

  it('handles complex JSON arg from the agent (step_marker style) without trailing-brace corruption', async () => {
    const r = await runWrapper('step_marker', '{"index":1,"total":4}');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ ok: true, result: { ok: true, index: 1, total: 4 } });
  });

  it('defaults to {} when no args are passed', async () => {
    const r = await runWrapper('no_args');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ ok: true, result: { ok: true } });
  });

  it('reports unknown-tool errors from the server', async () => {
    const r = await runWrapper('does_not_exist', '{}');
    // curl returns 22 on http errors when --fail is used; we don't pass --fail,
    // so exit is 0 but the body has the error envelope.
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ ok: false, error: expect.stringMatching(/Unknown tool/) });
  });

  it('errors if HUMANOIDE_PORT is missing', async () => {
    const noPortEnv: Record<string, string> = { ...process.env } as Record<string, string>;
    delete noPortEnv['HUMANOIDE_PORT'];
    let stderr = '';
    let code: number | null = 0;
    try {
      await exec(wrapperPath, ['echo', '{}'], { env: noPortEnv });
    } catch (err: unknown) {
      const e = err as { stderr?: string; code?: number };
      stderr = e.stderr ?? '';
      code = e.code ?? null;
    }
    expect(code).toBe(2);
    expect(stderr).toContain('HUMANOIDE_PORT not set');
  });
});

#!/usr/bin/env node
/**
 * Idempotent: returns 0 once the MCP Inspector is reachable on http://127.0.0.1:6274.
 * If already running, exits immediately. Otherwise spawns it detached via npx,
 * polls readiness for up to 90s, then exits — leaving the inspector running
 * for the demo to use.
 *
 * Logs go to /tmp/mcp-inspector.log so a later runbook step (or the user) can
 * `tail -f` them.
 */
import { spawn } from 'node:child_process';
import { openSync, closeSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const URL = 'http://127.0.0.1:6274';
const LOG = '/tmp/mcp-inspector.log';
const READY_TIMEOUT_MS = 90_000;
const POLL_MS = 1000;

async function isUp() {
  try {
    const res = await fetch(URL, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

async function main() {
  if (await isUp()) {
    console.log(`[start-mcp-inspector] already up at ${URL}`);
    return;
  }
  console.log(`[start-mcp-inspector] launching, logs → ${LOG}`);
  const out = openSync(LOG, 'w');
  const err = openSync(LOG, 'a');
  const child = spawn(
    'npx',
    ['-y', '@modelcontextprotocol/inspector'],
    {
      detached: true,
      stdio: ['ignore', out, err],
      env: {
        ...process.env,
        HOST: '0.0.0.0',
        MCP_AUTO_OPEN_ENABLED: 'false',
        DANGEROUSLY_OMIT_AUTH: 'true',
        // The proxy server (port 6277) enforces a DNS-rebinding origin allowlist.
        // Without this the embedded BrowserView's `http://127.0.0.1:6274` Origin
        // header is rejected when the UI's Connect button POSTs to the proxy.
        ALLOWED_ORIGINS: 'http://127.0.0.1:6274,http://localhost:6274',
      },
    },
  );
  child.unref();
  closeSync(out);
  closeSync(err);

  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await isUp()) {
      console.log(`[start-mcp-inspector] ready (pid=${child.pid})`);
      return;
    }
    await sleep(POLL_MS);
  }
  console.error(`[start-mcp-inspector] timed out after ${READY_TIMEOUT_MS}ms — see ${LOG}`);
  process.exit(1);
}

main().catch(e => {
  console.error('[start-mcp-inspector] error:', e?.message ?? e);
  process.exit(1);
});

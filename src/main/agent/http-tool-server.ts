import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ToolRegistry } from '../mcp/registry';
import { log } from '../log';

export interface HttpToolServer {
  port: number;
  close: () => Promise<void>;
}

const MAX_BODY_BYTES = 256 * 1024;

/**
 * Start a tiny HTTP server bound to 127.0.0.1 that dispatches
 *   POST /tool/<name>  body: <json-args>
 * to the given ToolRegistry, returning a JSON envelope:
 *   200 { ok: true, result: <handler return> }
 *   400 { ok: false, error: <message> }   (bad json / unknown tool / schema fail)
 *   500 { ok: false, error: <message> }   (handler threw)
 *
 * Only 127.0.0.1 — never bind to public interfaces.
 */
export function startHttpToolServer(registry: ToolRegistry): Promise<HttpToolServer> {
  return new Promise((resolveStart, rejectStart) => {
    const server = http.createServer((req, res) => {
      handleRequest(req, res, registry).catch(err => {
        replyJson(res, 500, { ok: false, error: `internal: ${String(err)}` });
      });
    });
    server.on('error', err => rejectStart(err));
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as AddressInfo;
      resolveStart({
        port: addr.port,
        close: () => new Promise<void>(r => server.close(() => r())),
      });
    });
  });
}

async function handleRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  registry: ToolRegistry,
): Promise<void> {
  if (req.method !== 'POST' || !req.url || !req.url.startsWith('/tool/')) {
    return replyJson(res, 404, { ok: false, error: `unknown route: ${req.method} ${req.url ?? ''}` });
  }
  const name = decodeURIComponent(req.url.slice('/tool/'.length));
  if (!name) return replyJson(res, 400, { ok: false, error: 'missing tool name' });

  let raw: string;
  try {
    raw = await readBody(req);
  } catch (err) {
    return replyJson(res, 413, { ok: false, error: String(err) });
  }
  let args: unknown = {};
  if (raw.trim().length > 0) {
    try { args = JSON.parse(raw); } catch {
      return replyJson(res, 400, { ok: false, error: 'body is not valid JSON' });
    }
  }

  const argsPreview = raw.length > 500 ? raw.slice(0, 497) + '…' : raw;
  const t0 = Date.now();
  log('http', `-> tool ${name} args=${argsPreview || '<empty>'}`);
  try {
    const result = await registry.invoke(name, args);
    log('http', `<- tool ${name} ok dur=${Date.now() - t0}ms`);
    return replyJson(res, 200, { ok: true, result });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const errName = err instanceof Error ? err.name : '';
    const isClientError = errName === 'ZodError' || /Unknown tool/i.test(message);
    log('http', `<- tool ${name} error dur=${Date.now() - t0}ms msg=${message.slice(0, 200)}`);
    return replyJson(res, isClientError ? 400 : 500, { ok: false, error: message });
  }
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error(`body exceeds ${MAX_BODY_BYTES} bytes`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', err => reject(err));
  });
}

function replyJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

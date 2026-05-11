import net from 'node:net';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const SOCKET = process.env['HUMANOIDE_MCP_SOCKET'];
if (!SOCKET) {
  console.error('HUMANOIDE_MCP_SOCKET env var not set');
  process.exit(1);
}

const socket = net.createConnection(SOCKET);
let buf = '';

interface RpcMessage { id: string; result?: unknown; error?: string }

const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

socket.on('data', chunk => {
  buf += chunk.toString('utf8');
  let idx: number;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    if (!line) continue;
    let msg: RpcMessage;
    try {
      msg = JSON.parse(line) as RpcMessage;
    } catch {
      continue;
    }
    const p = pending.get(msg.id);
    if (!p) continue;
    pending.delete(msg.id);
    if (msg.error) p.reject(new Error(msg.error));
    else p.resolve(msg.result);
  }
});

function rejectAllPending(reason: string): void {
  for (const [, p] of pending) p.reject(new Error(reason));
  pending.clear();
}

socket.on('error', err => {
  rejectAllPending(`MCP socket error: ${err.message}`);
});

socket.on('close', () => {
  rejectAllPending('MCP socket closed by main process');
  process.exit(0);
});

function rpc<T>(method: string, params: unknown): Promise<T> {
  return new Promise((resolve, reject) => {
    if (socket.destroyed) return reject(new Error('MCP socket is closed'));
    const id = Math.random().toString(36).slice(2);
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    socket.write(JSON.stringify({ id, method, params }) + '\n');
  });
}

const server = new Server(
  { name: 'agent-humanoide', version: '0.1.0' },
  { capabilities: { tools: {} } },
);

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return rpc<{ tools: Array<{ name: string; description: string; inputSchema?: unknown }> }>('tools/list', {});
});

server.setRequestHandler(CallToolRequestSchema, async req => {
  const result = await rpc<unknown>('tools/call', {
    name: req.params.name,
    arguments: req.params.arguments,
  });
  return { content: [{ type: 'text', text: JSON.stringify(result) }] };
});

await server.connect(new StdioServerTransport());

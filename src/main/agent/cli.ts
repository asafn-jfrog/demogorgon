import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';

export type StreamEvent =
  | { type: 'assistant'; text: string }
  | { type: 'tool_use'; name: string; input: unknown }
  | { type: 'result'; tool_use_id?: string; content: unknown }
  | { type: 'system'; message: string };

export function parseStreamJsonLine(line: string): StreamEvent | null {
  let obj: unknown;
  try {
    obj = JSON.parse(line);
  } catch {
    return null;
  }
  if (!obj || typeof obj !== 'object') return null;
  const o = obj as { type?: unknown; [key: string]: unknown };
  if (typeof o.type !== 'string') return null;
  if (o.type === 'assistant' && typeof o['text'] === 'string') {
    return { type: 'assistant', text: o['text'] };
  }
  if (o.type === 'tool_use' && typeof o['name'] === 'string') {
    return { type: 'tool_use', name: o['name'], input: o['input'] };
  }
  if (o.type === 'result') {
    const out: StreamEvent = { type: 'result', content: o['content'] };
    if (typeof o['tool_use_id'] === 'string') out.tool_use_id = o['tool_use_id'];
    return out;
  }
  if (o.type === 'system') {
    return { type: 'system', message: typeof o['message'] === 'string' ? o['message'] : '' };
  }
  return null;
}

export interface CliOptions {
  provider: 'claude' | 'cursor';
  cwd: string;
  mcpServerCommand: string[]; // e.g. ["node", "/abs/path/to/mcp-stdio-runner.js"]
  extraEnv?: Record<string, string>;
  onEvent: (e: StreamEvent) => void;
  onExit: (code: number | null) => void;
}

export class AgentCli {
  private proc: ChildProcessWithoutNullStreams | null = null;

  start(opts: CliOptions): void {
    if (this.proc) throw new Error('AgentCli already running');
    const args = opts.provider === 'claude'
      ? ['-p', '--output-format', 'stream-json', '--input-format', 'stream-json',
         '--mcp-server', opts.mcpServerCommand.join(' ')]
      : ['agent', '--stream-json', '--mcp', opts.mcpServerCommand.join(' ')];
    const cmd = opts.provider === 'claude' ? 'claude' : 'cursor-agent';
    this.proc = spawn(cmd, args, {
      cwd: opts.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...(opts.extraEnv ?? {}) },
    });

    const rl = createInterface({ input: this.proc.stdout });
    rl.on('line', line => {
      const evt = parseStreamJsonLine(line);
      if (evt) opts.onEvent(evt);
    });
    this.proc.stderr.on('data', (chunk: Buffer) => {
      opts.onEvent({ type: 'system', message: chunk.toString('utf8') });
    });
    this.proc.on('error', err => {
      opts.onEvent({ type: 'system', message: `cli spawn error: ${err.message}` });
      opts.onExit(null);
    });
    this.proc.on('exit', code => {
      this.proc = null;
      opts.onExit(code);
    });
  }

  send(text: string): void {
    if (!this.proc) return;
    this.proc.stdin.write(JSON.stringify({ type: 'user', text }) + '\n');
  }

  stop(): void {
    if (!this.proc) return;
    try { this.proc.kill('SIGINT'); } catch { /* ignore */ }
    this.proc = null;
  }

  isRunning(): boolean {
    return this.proc !== null;
  }
}

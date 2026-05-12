import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { log } from '../log';

export type StreamEvent =
  | { type: 'assistant'; text: string }
  | { type: 'tool_use'; name: string; input: unknown }
  | { type: 'result'; tool_use_id?: string; content: unknown }
  | { type: 'system'; message: string };

type ContentBlock = Record<string, unknown>;

function readBlocks(value: unknown): ContentBlock[] {
  if (!value || typeof value !== 'object') return [];
  const message = (value as { message?: unknown }).message;
  if (!message || typeof message !== 'object') return [];
  const content = (message as { content?: unknown }).content;
  return Array.isArray(content) ? (content as ContentBlock[]) : [];
}

function blockToEvents(block: ContentBlock): StreamEvent[] {
  if (block['type'] === 'text' && typeof block['text'] === 'string') {
    return [{ type: 'assistant', text: block['text'] }];
  }
  if (block['type'] === 'tool_use' && typeof block['name'] === 'string') {
    return [{ type: 'tool_use', name: block['name'], input: block['input'] }];
  }
  if (block['type'] === 'tool_result') {
    const out: StreamEvent = { type: 'result', content: block['content'] };
    if (typeof block['tool_use_id'] === 'string') out.tool_use_id = block['tool_use_id'];
    return [out];
  }
  if (block['type'] === 'thinking' && typeof block['thinking'] === 'string') {
    const t = block['thinking'];
    const trunc = t.length > 240 ? t.slice(0, 237) + '…' : t;
    return [{ type: 'system', message: `[thinking] ${trunc}` }];
  }
  if (typeof block['type'] === 'string') {
    return [{ type: 'system', message: `[?block:${block['type']}]` }];
  }
  return [];
}

/**
 * Parse one line of Claude Code's `--output-format stream-json`. Handles:
 * - `assistant`/`user` with `message.content[]` blocks (text, tool_use, tool_result)
 * - `system` with optional `subtype`
 * - `result` summary line at end of session
 * - Legacy flat shapes (kept for backwards compat with older mocked tests)
 */
export function parseStreamJsonLine(line: string): StreamEvent[] {
  let obj: unknown;
  try {
    obj = JSON.parse(line);
  } catch {
    return [];
  }
  if (!obj || typeof obj !== 'object') return [];
  const o = obj as Record<string, unknown>;
  if (typeof o['type'] !== 'string') return [];

  if (o['type'] === 'assistant') {
    const blocks = readBlocks(o);
    if (blocks.length > 0) return blocks.flatMap(blockToEvents);
    if (typeof o['text'] === 'string') return [{ type: 'assistant', text: o['text'] }];
    return [];
  }

  if (o['type'] === 'user') {
    return readBlocks(o).flatMap(blockToEvents);
  }

  if (o['type'] === 'tool_use' && typeof o['name'] === 'string') {
    return [{ type: 'tool_use', name: o['name'], input: o['input'] }];
  }

  if (o['type'] === 'result') {
    const subtype = typeof o['subtype'] === 'string' ? o['subtype'] : '';
    const isError = o['is_error'] === true;
    const text = typeof o['result'] === 'string' ? o['result'] : '';
    const label = `[result${subtype ? ':' + subtype : ''}${isError ? ' ERR' : ''}]`;
    return [{ type: 'system', message: `${label} ${text}`.trim() }];
  }

  if (o['type'] === 'system') {
    const subtype = typeof o['subtype'] === 'string' ? o['subtype'] : '';
    const raw = typeof o['message'] === 'string' ? o['message'] : '';
    if (subtype && raw) return [{ type: 'system', message: `[${subtype}] ${raw}` }];
    if (subtype) return [{ type: 'system', message: `[${subtype}]` }];
    return [{ type: 'system', message: raw }];
  }

  // Anything else (rate_limit_event, control_request, etc.) — surface so we
  // can see when claude does something we didn't model.
  return [{ type: 'system', message: `[?event:${o['type']}]` }];
}

export interface CliOptions {
  cwd: string;
  /** Env added on top of process.env for the claude CLI subprocess. */
  extraEnv?: Record<string, string>;
  onEvent: (e: StreamEvent) => void;
  onExit: (code: number | null) => void;
}

export class AgentCli {
  private proc: ChildProcessWithoutNullStreams | null = null;

  start(opts: CliOptions): void {
    if (this.proc) throw new Error('AgentCli already running');
    const args = [
      '-p', '--verbose',
      '--output-format', 'stream-json',
      '--input-format', 'stream-json',
    ];
    log('cli', 'spawning claude', { args, cwd: opts.cwd, extraEnv: Object.keys(opts.extraEnv ?? {}) });
    this.proc = spawn('claude', args, {
      cwd: opts.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...(opts.extraEnv ?? {}) },
    });
    log('cli', `spawned pid=${this.proc.pid}`);

    let lineCount = 0;
    const rl = createInterface({ input: this.proc.stdout });
    rl.on('line', line => {
      lineCount += 1;
      const events = parseStreamJsonLine(line);
      if (events.length === 0 && line.trim()) {
        log('cli', `unparseable stdout line #${lineCount}`, { preview: line.slice(0, 200) });
      }
      for (const evt of events) {
        if (evt.type === 'tool_use') log('cli', `<- tool_use ${evt.name}`);
        else if (evt.type === 'result') log('cli', '<- tool_result');
        else if (evt.type === 'system') log('cli', '<- system', { msg: evt.message.slice(0, 200) });
        opts.onEvent(evt);
      }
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
    if (!this.proc) {
      log('cli', 'send() called with no process running');
      return;
    }
    const envelope = {
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'text', text }],
      },
    };
    const preview = text.length > 120 ? text.slice(0, 117) + '…' : text;
    log('cli', `-> stdin: ${preview}`);
    this.proc.stdin.write(JSON.stringify(envelope) + '\n');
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

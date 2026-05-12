import { spawn, type IPty } from 'node-pty';
import type { ScreenSnapshotTerminal } from '../../shared/types';

export interface TerminalControllerOptions {
  shell?: string;
  cwd?: string;
  cols?: number;
  rows?: number;
  onData: (chunk: string) => void;
  onExit?: (code: number) => void;
}

const TAIL_MAX_LINES = 40;
// Matches CSI escapes (ESC [ ... letter) and the lone ESC sequences we see
// from common shells. Sufficient for tail extraction; do NOT use this output
// to render — it's narration ground truth, not display.
const ANSI_RE = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][\s\S]*?(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

function cleanEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

function stripAnsi(s: string): string {
  return s.replace(ANSI_RE, '');
}

export class TerminalController {
  private pty: IPty | null = null;
  private sinks = new Set<(chunk: string) => void>();
  private tailLines: string[] = [''];   // current line is tailLines[last]
  private cols = 0;
  private rows = 0;

  start(opts: TerminalControllerOptions): void {
    if (this.pty) return;
    const shell = opts.shell ?? process.env['SHELL'] ?? '/bin/zsh';
    this.cols = opts.cols ?? 200;
    this.rows = opts.rows ?? 50;
    this.pty = spawn(shell, [], {
      name: 'xterm-color',
      cols: this.cols,
      rows: this.rows,
      cwd: opts.cwd ?? process.env['HOME'] ?? process.cwd(),
      env: cleanEnv(),
    });
    this.pty.onData(chunk => {
      this.ingest(chunk);
      opts.onData(chunk);
      for (const sink of this.sinks) sink(chunk);
    });
    const onExit = opts.onExit;
    if (onExit) this.pty.onExit(({ exitCode }) => onExit(exitCode));
  }

  /** Subscribe to incoming PTY data. Returns an unsubscribe. */
  addSink(fn: (chunk: string) => void): () => void {
    this.sinks.add(fn);
    return () => {
      this.sinks.delete(fn);
    };
  }

  write(chunk: string): void {
    this.pty?.write(chunk);
  }

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    this.pty?.resize(cols, rows);
  }

  kill(): void {
    this.pty?.kill();
    this.pty = null;
  }

  captureTerminalSnapshot(): ScreenSnapshotTerminal | null {
    if (!this.pty && this.tailLines.length === 1 && this.tailLines[0] === '') return null;
    const tailJoined = this.tailLines.join('\n');
    const last = this.tailLines[this.tailLines.length - 1] ?? '';
    return {
      cols: this.cols || 0,
      rows: this.rows || 0,
      cursor: { row: this.tailLines.length - 1, col: last.length },
      tail: tailJoined,
      last_line: last,
    };
  }

  private ingest(chunk: string): void {
    // Normalize line endings: CRLF and bare CR both terminate the current
    // line. We keep ANSI-stripped data only for snapshot purposes.
    const cleaned = stripAnsi(chunk).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (!cleaned) return;
    const parts = cleaned.split('\n');
    for (let i = 0; i < parts.length; i++) {
      const piece = parts[i]!;
      const lastIdx = this.tailLines.length - 1;
      this.tailLines[lastIdx] = (this.tailLines[lastIdx] ?? '') + piece;
      const hasMore = i < parts.length - 1;
      if (hasMore) this.tailLines.push('');
    }
    while (this.tailLines.length > TAIL_MAX_LINES) this.tailLines.shift();
  }

  // Test seam — the real pty path calls `ingest` from its `onData` callback.
  // Tests use this to drive the tail buffer without spawning a shell.
  ingestForTest(chunk: string): void {
    this.ingest(chunk);
  }
}

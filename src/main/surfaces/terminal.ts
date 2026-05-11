import { spawn, type IPty } from 'node-pty';

export interface TerminalControllerOptions {
  shell?: string;
  cwd?: string;
  cols?: number;
  rows?: number;
  onData: (chunk: string) => void;
  onExit?: (code: number) => void;
}

function cleanEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
}

export class TerminalController {
  private pty: IPty | null = null;
  private sinks = new Set<(chunk: string) => void>();

  start(opts: TerminalControllerOptions): void {
    if (this.pty) return;
    const shell = opts.shell ?? process.env['SHELL'] ?? '/bin/zsh';
    this.pty = spawn(shell, [], {
      name: 'xterm-color',
      cols: opts.cols ?? 100,
      rows: opts.rows ?? 30,
      cwd: opts.cwd ?? process.env['HOME'] ?? process.cwd(),
      env: cleanEnv(),
    });
    this.pty.onData(chunk => {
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
    this.pty?.resize(cols, rows);
  }

  kill(): void {
    this.pty?.kill();
    this.pty = null;
  }
}

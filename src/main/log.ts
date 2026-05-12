import fs from 'node:fs';
import path from 'node:path';

const LOG_DIR = path.resolve(process.cwd(), 'logs');
const LOG_FILE = path.join(LOG_DIR, 'dev.log');

let stream: fs.WriteStream | null = null;
let lastTs = Date.now();

function ensureStream(): fs.WriteStream | null {
  if (stream) return stream;
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    stream = fs.createWriteStream(LOG_FILE, { flags: 'w' });
    return stream;
  } catch {
    return null;
  }
}

function fmtExtra(extra: unknown): string {
  if (extra === undefined) return '';
  if (typeof extra === 'string') return ' ' + extra;
  try {
    return ' ' + JSON.stringify(extra);
  } catch {
    return ' [unserializable]';
  }
}

export function log(tag: string, msg: string, extra?: unknown): void {
  const now = Date.now();
  const delta = now - lastTs;
  lastTs = now;
  const iso = new Date(now).toISOString();
  const line = `${iso} [+${delta}ms] [${tag}] ${msg}${fmtExtra(extra)}\n`;
  process.stderr.write(line);
  const s = ensureStream();
  if (s) s.write(line);
}

export function logFilePath(): string {
  return LOG_FILE;
}

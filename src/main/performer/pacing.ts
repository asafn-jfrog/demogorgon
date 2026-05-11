import { AbortedError } from './abort';

export interface TypePacingOptions {
  delayMs: number;
  signal?: AbortSignal;
  onChar: (char: string, index: number) => void | Promise<void>;
}

export interface TypePacingResult {
  typedCount: number;
  aborted: boolean;
}

/**
 * Emits each character of `text` through `onChar`, waiting `delayMs` between
 * characters (no delay after the last char). If `signal` aborts mid-stream,
 * resolves with `{ aborted: true, typedCount }` rather than throwing.
 *
 * Contract: this function NEVER throws on abort. It returns a result object.
 * (Compare with `sleep`, which rejects with `AbortedError` on abort — that's
 * intentional: callers of the low-level primitive must handle rejection.)
 */
export async function typeWithPacing(
  text: string,
  opts: TypePacingOptions,
): Promise<TypePacingResult> {
  for (let i = 0; i < text.length; i++) {
    if (opts.signal?.aborted) return { typedCount: i, aborted: true };
    await opts.onChar(text[i]!, i);
    if (i < text.length - 1 && opts.delayMs > 0) {
      try {
        await sleep(opts.delayMs, opts.signal);
      } catch (err) {
        if (err instanceof AbortedError) return { typedCount: i + 1, aborted: true };
        throw err;
      }
    }
  }
  return { typedCount: text.length, aborted: false };
}

/**
 * Wait `ms` milliseconds, or reject with `AbortedError` if `signal` aborts.
 * Cleans up its abort listener on both paths.
 *
 * Contract: this function REJECTS on abort (unlike `typeWithPacing` /
 * `tweenCursor`, which return a result with `aborted: true`).
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new AbortedError());
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(new AbortedError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface TweenOptions {
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  durationMs: number;
  signal?: AbortSignal;
  onFrame: (x: number, y: number) => void | Promise<void>;
}

export interface TweenResult {
  aborted: boolean;
}

/**
 * Animates a value from (fromX, fromY) to (toX, toY) over `durationMs` at
 * 60fps target, easing in/out cubic. Emits both the starting frame (i=0)
 * and the final frame (i=frames). If `signal` aborts mid-tween, resolves
 * with `{ aborted: true }` rather than throwing.
 *
 * Contract: same as `typeWithPacing` — never throws on abort.
 */
export async function tweenCursor(opts: TweenOptions): Promise<TweenResult> {
  const fps = 60;
  const frames = Math.max(1, Math.round((opts.durationMs / 1000) * fps));
  const frameMs = opts.durationMs / frames;
  for (let i = 0; i <= frames; i++) {
    if (opts.signal?.aborted) return { aborted: true };
    const t = i / frames;
    const eased = easeInOutCubic(t);
    const x = opts.fromX + (opts.toX - opts.fromX) * eased;
    const y = opts.fromY + (opts.toY - opts.fromY) * eased;
    await opts.onFrame(x, y);
    if (i < frames) {
      try {
        await sleep(frameMs, opts.signal);
      } catch (err) {
        if (err instanceof AbortedError) return { aborted: true };
        throw err;
      }
    }
  }
  return { aborted: false };
}

function easeInOutCubic(t: number): number {
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

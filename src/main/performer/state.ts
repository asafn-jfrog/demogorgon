import type { DemoStatus } from '../../shared/types';
import { log } from '../log';

export type StateEvent =
  | { type: 'start' }
  | { type: 'ready' }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'stop' }
  | { type: 'end' }
  | { type: 'error'; message: string }
  | { type: 'step'; index: number; total: number };

export interface StateSnapshot {
  status: DemoStatus;
  currentStep?: number;
  totalSteps?: number;
  errorMessage?: string;
}

export type DispatchResult = 'ok' | 'ignored';
export type Observer = (snapshot: StateSnapshot) => void;

const TRANSITIONS: Record<DemoStatus, Partial<Record<StateEvent['type'], DemoStatus>>> = {
  idle:     { start: 'starting' },
  starting: { ready: 'running', error: 'errored', stop: 'stopped' },
  running:  { pause: 'paused', stop: 'stopped', end: 'done', error: 'errored', step: 'running' },
  paused:   { resume: 'running', stop: 'stopped', error: 'errored' },
  stopped:  { start: 'starting' },
  done:     { start: 'starting' },
  errored:  { start: 'starting' },
};

export class DemoStateMachine {
  private snapshot: StateSnapshot = { status: 'idle' };
  private observers = new Set<Observer>();

  get status(): DemoStatus {
    return this.snapshot.status;
  }

  getSnapshot(): StateSnapshot {
    return { ...this.snapshot };
  }

  dispatch(event: StateEvent): DispatchResult {
    const next = TRANSITIONS[this.snapshot.status][event.type];
    if (!next) {
      log('state', `ignored ${event.type} in ${this.snapshot.status}`);
      return 'ignored';
    }
    log('state', `${this.snapshot.status} -> ${next}`, event.type === 'step' ? { index: event.index, total: event.total } : event.type === 'error' ? { message: event.message } : undefined);

    // Entering `starting` resets per-run fields so stale errorMessage and
    // step counters from a prior run never leak into the new run.
    let nextSnapshot: StateSnapshot =
      next === 'starting' ? { status: 'starting' } : { ...this.snapshot, status: next };

    if (event.type === 'step') {
      nextSnapshot.currentStep = event.index;
      nextSnapshot.totalSteps = event.total;
    }
    if (event.type === 'error') {
      nextSnapshot.errorMessage = event.message;
    }

    this.snapshot = nextSnapshot;
    const snap = this.getSnapshot();
    for (const obs of this.observers) {
      try {
        obs(snap);
      } catch (err) {
        log('state', 'observer threw, continuing', { err: String(err) });
      }
    }
    return 'ok';
  }

  subscribe(fn: Observer): () => void {
    this.observers.add(fn);
    return () => this.observers.delete(fn);
  }
}

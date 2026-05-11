import { describe, it, expect, vi } from 'vitest';
import { DemoStateMachine } from '../src/main/performer/state';

describe('DemoStateMachine', () => {
  it('starts in idle', () => {
    const m = new DemoStateMachine();
    expect(m.status).toBe('idle');
  });

  it('idle → starting → running on start+ready', () => {
    const m = new DemoStateMachine();
    m.dispatch({ type: 'start' });
    expect(m.status).toBe('starting');
    m.dispatch({ type: 'ready' });
    expect(m.status).toBe('running');
  });

  it('pause / resume from running', () => {
    const m = new DemoStateMachine();
    m.dispatch({ type: 'start' });
    m.dispatch({ type: 'ready' });
    m.dispatch({ type: 'pause' });
    expect(m.status).toBe('paused');
    m.dispatch({ type: 'resume' });
    expect(m.status).toBe('running');
  });

  it('stop from running → stopped', () => {
    const m = new DemoStateMachine();
    m.dispatch({ type: 'start' });
    m.dispatch({ type: 'ready' });
    m.dispatch({ type: 'stop' });
    expect(m.status).toBe('stopped');
  });

  it('rejects invalid transitions silently and logs', () => {
    const m = new DemoStateMachine();
    expect(() => m.dispatch({ type: 'pause' })).not.toThrow();
    expect(m.status).toBe('idle');
  });

  it('notifies observers on each transition', () => {
    const m = new DemoStateMachine();
    const fn = vi.fn();
    m.subscribe(fn);
    m.dispatch({ type: 'start' });
    expect(fn).toHaveBeenCalledWith(expect.objectContaining({ status: 'starting' }));
  });

  it('dispatch returns "ok" on valid transitions and "ignored" otherwise', () => {
    const m = new DemoStateMachine();
    expect(m.dispatch({ type: 'start' })).toBe('ok');
    expect(m.dispatch({ type: 'pause' })).toBe('ignored');
  });

  it('step event populates currentStep and totalSteps', () => {
    const m = new DemoStateMachine();
    m.dispatch({ type: 'start' });
    m.dispatch({ type: 'ready' });
    m.dispatch({ type: 'step', index: 2, total: 5 });
    expect(m.getSnapshot()).toMatchObject({ status: 'running', currentStep: 2, totalSteps: 5 });
  });

  it('error event populates errorMessage', () => {
    const m = new DemoStateMachine();
    m.dispatch({ type: 'start' });
    m.dispatch({ type: 'error', message: 'oops' });
    expect(m.getSnapshot()).toMatchObject({ status: 'errored', errorMessage: 'oops' });
  });

  it('end from running → done', () => {
    const m = new DemoStateMachine();
    m.dispatch({ type: 'start' });
    m.dispatch({ type: 'ready' });
    m.dispatch({ type: 'end' });
    expect(m.status).toBe('done');
  });

  it('restarting clears stale errorMessage and step counters', () => {
    const m = new DemoStateMachine();
    m.dispatch({ type: 'start' });
    m.dispatch({ type: 'ready' });
    m.dispatch({ type: 'step', index: 3, total: 5 });
    m.dispatch({ type: 'error', message: 'boom' });
    expect(m.getSnapshot().errorMessage).toBe('boom');
    m.dispatch({ type: 'start' });
    const snap = m.getSnapshot();
    expect(snap.status).toBe('starting');
    expect(snap.errorMessage).toBeUndefined();
    expect(snap.currentStep).toBeUndefined();
    expect(snap.totalSteps).toBeUndefined();
  });

  it('isolates observer exceptions (other observers still called)', () => {
    const m = new DemoStateMachine();
    const a = vi.fn(() => { throw new Error('boom'); });
    const b = vi.fn();
    m.subscribe(a);
    m.subscribe(b);
    m.dispatch({ type: 'start' });
    expect(a).toHaveBeenCalled();
    expect(b).toHaveBeenCalled();
  });
});

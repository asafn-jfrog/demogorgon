import { describe, it, expect } from 'vitest';
import { parseStreamJsonLine } from '../src/main/agent/cli';

describe('parseStreamJsonLine', () => {
  it('parses an assistant text event', () => {
    const e = parseStreamJsonLine('{"type":"assistant","text":"hello"}');
    expect(e).toEqual({ type: 'assistant', text: 'hello' });
  });

  it('parses a tool_use event', () => {
    const e = parseStreamJsonLine('{"type":"tool_use","name":"narrate","input":{"text":"hi"}}');
    expect(e).toEqual({ type: 'tool_use', name: 'narrate', input: { text: 'hi' } });
  });

  it('parses a system message event', () => {
    const e = parseStreamJsonLine('{"type":"system","message":"warmup"}');
    expect(e).toEqual({ type: 'system', message: 'warmup' });
  });

  it('returns null for non-json garbage', () => {
    expect(parseStreamJsonLine('not json')).toBeNull();
  });

  it('returns null for json without a known type', () => {
    expect(parseStreamJsonLine('{"foo":"bar"}')).toBeNull();
  });
});

import { describe, it, expect } from 'vitest';
import { parseStreamJsonLine } from '../src/main/agent/cli';

describe('parseStreamJsonLine', () => {
  it('parses legacy flat assistant event', () => {
    expect(parseStreamJsonLine('{"type":"assistant","text":"hello"}')).toEqual([
      { type: 'assistant', text: 'hello' },
    ]);
  });

  it('parses legacy flat tool_use event', () => {
    expect(
      parseStreamJsonLine('{"type":"tool_use","name":"narrate","input":{"text":"hi"}}'),
    ).toEqual([{ type: 'tool_use', name: 'narrate', input: { text: 'hi' } }]);
  });

  it('parses legacy flat system message event', () => {
    expect(parseStreamJsonLine('{"type":"system","message":"warmup"}')).toEqual([
      { type: 'system', message: 'warmup' },
    ]);
  });

  it('returns empty array for non-json garbage', () => {
    expect(parseStreamJsonLine('not json')).toEqual([]);
  });

  it('returns empty array for json without a known type', () => {
    expect(parseStreamJsonLine('{"foo":"bar"}')).toEqual([]);
  });

  it('parses claude assistant message with text + tool_use content blocks', () => {
    const line = JSON.stringify({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Sure, navigating now.' },
          { type: 'tool_use', id: 'toolu_1', name: 'browser_goto', input: { url: 'http://cnn.com' } },
        ],
      },
    });
    expect(parseStreamJsonLine(line)).toEqual([
      { type: 'assistant', text: 'Sure, navigating now.' },
      { type: 'tool_use', name: 'browser_goto', input: { url: 'http://cnn.com' } },
    ]);
  });

  it('parses claude user message carrying a tool_result block', () => {
    const line = JSON.stringify({
      type: 'user',
      message: {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' },
        ],
      },
    });
    expect(parseStreamJsonLine(line)).toEqual([
      { type: 'result', tool_use_id: 'toolu_1', content: 'ok' },
    ]);
  });

  it('parses system init event with subtype', () => {
    const line = JSON.stringify({ type: 'system', subtype: 'init', message: 'booted' });
    expect(parseStreamJsonLine(line)).toEqual([{ type: 'system', message: '[init] booted' }]);
  });

  it('parses final result event into a system summary', () => {
    const line = JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: 'Demo finished.',
    });
    expect(parseStreamJsonLine(line)).toEqual([
      { type: 'system', message: '[result:success] Demo finished.' },
    ]);
  });
});

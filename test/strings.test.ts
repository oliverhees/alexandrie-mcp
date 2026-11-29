import { describe, expect, it } from 'vitest';
import { applyContentOperations } from '../src/services/content-edit.js';
import { tokenMatches } from '../src/transports/http.js';
import { parseAtxHeading, trimChar, trimEndChar, trimStartChar } from '../src/util/strings.js';

describe('string helpers', () => {
  it('trims characters', () => {
    expect(trimEndChar('a///', '/')).toBe('a');
    expect(trimStartChar('\n\nx\n', '\n')).toBe('x\n');
    expect(trimChar('\n\n', '\n')).toBe('');
    expect(trimChar('', '\n')).toBe('');
  });

  it.each([
    ['# Title', { level: 1, title: 'Title' }],
    ['###   Spaced   ', { level: 3, title: 'Spaced' }],
    ['## Closed ##', { level: 2, title: 'Closed' }],
    ['## C# language', { level: 2, title: 'C# language' }],
    ['## #', { level: 2, title: '' }],
    ['#NoSpace', undefined],
    ['####### seven', undefined],
    ['text', undefined],
  ])('parses heading %j', (line, expected) => {
    expect(parseAtxHeading(line)).toEqual(expected);
  });

  it('stays linear on adversarial input (ReDoS regression)', () => {
    const evil = '#' + ' '.repeat(100_000) + '#'.repeat(100_000) + 'x';
    const doc = `${evil}\n${'\n'.repeat(100_000)}x`;
    const t0 = Date.now();
    parseAtxHeading(evil);
    applyContentOperations(doc, [{ type: 'append', text: 'y' + '\n'.repeat(100_000) }]);
    expect(tokenMatches('Bearer ' + ' '.repeat(100_000), 'x'.repeat(32))).toBe(false);
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

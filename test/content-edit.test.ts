import { describe, expect, it } from 'vitest';
import { ToolInputError } from '../src/alexandrie/errors.js';
import { applyContentOperations, outline } from '../src/services/content-edit.js';

const DOC = `# Title

Intro text.

## Tasks

- [ ] one

## Notes

Some notes.

\`\`\`md
## Not a heading
\`\`\`

### Sub

Deep.
`;

describe('applyContentOperations', () => {
  it('appends and prepends with blank-line separation', () => {
    const { content } = applyContentOperations('a', [
      { type: 'append', text: 'b' },
      { type: 'prepend', text: 'z' },
    ]);
    expect(content).toBe('z\n\na\n\nb\n');
  });

  it('replaces exact text and enforces the expected count', () => {
    expect(applyContentOperations('x y x', [{ type: 'replace', find: 'y', replace: 'Y' }]).content).toBe('x Y x');
    expect(() => applyContentOperations('x y x', [{ type: 'replace', find: 'x', replace: 'X' }])).toThrow(/expected 1/);
    expect(applyContentOperations('x y x', [{ type: 'replace', find: 'x', replace: 'X', replace_all: true }]).content).toBe('X y X');
    expect(applyContentOperations('x y x', [{ type: 'replace', find: 'x', replace: 'X', expected_count: 2 }]).content).toBe('X y X');
    expect(() => applyContentOperations('abc', [{ type: 'replace', find: 'q', replace: '' }])).toThrow(ToolInputError);
  });

  it('inserts after a heading', () => {
    const { content } = applyContentOperations(DOC, [{ type: 'insert_after_heading', heading: '## Tasks', text: '- [ ] zero' }]);
    expect(content).toContain('## Tasks\n\n- [ ] zero\n\n- [ ] one');
  });

  it('replaces a section up to the next heading of same or higher level, including subsections', () => {
    const { content } = applyContentOperations(DOC, [{ type: 'replace_section', heading: 'Notes', text: 'New notes.' }]);
    expect(content).toContain('## Notes\n\nNew notes.\n');
    expect(content).not.toContain('Some notes.');
    expect(content).not.toContain('### Sub'); // subsection belongs to Notes
    expect(content).toContain('## Tasks');
  });

  it('ignores headings inside code fences', () => {
    expect(outline(DOC).map(h => h.title)).toEqual(['Title', 'Tasks', 'Notes', 'Sub']);
    expect(() => applyContentOperations(DOC, [{ type: 'delete_section', heading: 'Not a heading' }])).toThrow(/not found/);
  });

  it('deletes a section', () => {
    const { content } = applyContentOperations(DOC, [{ type: 'delete_section', heading: 'Tasks' }]);
    expect(content).not.toContain('Tasks');
    expect(content).toContain('## Notes');
  });

  it('is atomic: a failing operation aborts all', () => {
    expect(() =>
      applyContentOperations(DOC, [
        { type: 'append', text: 'ok' },
        { type: 'insert_after_heading', heading: 'Missing', text: 'x' },
      ]),
    ).toThrow(/Available headings/);
  });

  it('rejects ambiguous headings', () => {
    expect(() => applyContentOperations('# A\n\n# A\n', [{ type: 'replace_section', heading: 'A', text: 'x' }])).toThrow(/ambiguous/);
  });
});

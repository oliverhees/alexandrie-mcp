import { describe, expect, it } from 'vitest';
import type { AlexandrieNode } from '../src/alexandrie/types.js';
import { columnOfCard, DEFAULT_COLUMNS, nextColumnId, readKanban, resolveColumn } from '../src/services/kanban.js';
import { ancestry, buildForest, descendants, formatTags, parseTags, renderTree, summarize } from '../src/services/tree.js';

const n = (id: string, name: string, role: number, parent_id?: string, extra: Partial<AlexandrieNode> = {}): AlexandrieNode => ({
  id,
  name,
  role,
  parent_id: parent_id ?? null,
  user_id: '1',
  created_timestamp: 1,
  updated_timestamp: 2,
  ...extra,
});

const NODES = [
  n('1', 'WS', 1),
  n('2', 'Cat', 2, '1'),
  n('3', 'Doc', 3, '2', { tags: 'a, b', order: -1 }),
  n('4', 'Sub', 3, '3'),
  n('5', 'Orphan', 3, '999'),
  n('6', 'File', 4, '2', { size: 10 }),
];

describe('tree', () => {
  it('builds a forest with orphans as roots', () => {
    const { roots, children } = buildForest(NODES);
    expect(roots.map(r => r.id).sort()).toEqual(['1', '5']);
    expect(children.get('2')!.map(c => c.id)).toEqual(['3', '6']);
  });

  it('renders an outline with depth limit and role filter', () => {
    const t = renderTree(NODES, { maxDepth: 1, includeRoles: new Set([1, 2, 3]), maxLines: 100 });
    expect(t.text).toContain('- [workspace] WS (id:1)');
    expect(t.text).toContain('  - [category] Cat (id:2) …2 children');
    expect(t.text).not.toContain('File');
    const full = renderTree(NODES, { rootId: '2', maxDepth: 5, includeRoles: new Set([2, 3, 4]), maxLines: 100 });
    expect(full.text).toContain('#a #b {pinned}');
    expect(full.text).toContain('[resource] File');
  });

  it('truncates long outputs', () => {
    const t = renderTree(NODES, { maxDepth: 5, includeRoles: new Set([1, 2, 3, 4]), maxLines: 2 });
    expect(t.truncated).toBe(true);
    expect(t.lines).toBe(2);
  });

  it('computes descendants and ancestry, robust against cycles', () => {
    expect(descendants(NODES, '1').map(d => d.id)).toEqual(['2', '3', '6', '4']);
    expect(ancestry(NODES, '4').map(a => a.name)).toEqual(['WS', 'Cat', 'Doc', 'Sub']);
    const cyclic = [n('a', 'A', 2, 'b'), n('b', 'B', 2, 'a')];
    expect(ancestry(cyclic, 'a')).toHaveLength(2);
    expect(descendants(cyclic, 'a').length).toBeLessThanOrEqual(1);
  });

  it('handles tags', () => {
    expect(parseTags(' a, ,b ')).toEqual(['a', 'b']);
    expect(formatTags(['a', 'a', ' b '])).toBe('a,b');
    expect(summarize(NODES[2]!)).toMatchObject({ tags: ['a', 'b'], pinned: true, role: 'document' });
  });
});

describe('kanban', () => {
  it('falls back to default columns', () => {
    const d = readKanban(n('1', 'WS', 1));
    expect(d.columns).toEqual(DEFAULT_COLUMNS);
    expect(columnOfCard(d, 'x')).toBe('0');
  });

  it('resolves columns by id or title and reports alternatives', () => {
    const d = readKanban(n('1', 'WS', 1));
    expect(resolveColumn(d, '2').title).toBe('In Progress');
    expect(resolveColumn(d, 'in progress').id).toBe('2');
    expect(() => resolveColumn(d, 'Nope')).toThrow(/Backlog/);
  });

  it('does not mutate stored metadata and computes new ids', () => {
    const node = n('1', 'WS', 1, undefined, {
      metadata: { kanban: { columns: [{ id: '7', title: 'X', color: 1, order: 0 }], cardColumns: { c: '7' }, users: {} } },
    });
    const d = readKanban(node);
    d.columns[0]!.title = 'changed';
    expect((node.metadata as any).kanban.columns[0].title).toBe('X');
    expect(nextColumnId(d)).toBe('8');
    expect(columnOfCard(d, 'c')).toBe('7');
  });
});

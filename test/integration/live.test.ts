/**
 * Live integration test against a real Alexandrie backend.
 *
 *   ALEXANDRIE_IT_URL=http://localhost:8201 \
 *   ALEXANDRIE_IT_USERNAME=agentbot ALEXANDRIE_IT_PASSWORD=... \
 *   ALEXANDRIE_IT_SHARE_WITH=seconduser \
 *   npm run test:integration
 *
 * Creates a temporary workspace and deletes it at the end. Never run it
 * against production data with an account that owns important content.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, type Harness } from '../helpers/harness.js';

const URL_ = process.env.ALEXANDRIE_IT_URL;
const run = URL_ ? describe : describe.skip;

run('live Alexandrie', () => {
  let h: Harness;
  let ws: string;

  beforeAll(async () => {
    h = await connect(fetch, {
      ALEXANDRIE_API_URL: URL_!,
      ALEXANDRIE_USERNAME: process.env.ALEXANDRIE_IT_USERNAME ?? '',
      ALEXANDRIE_PASSWORD: process.env.ALEXANDRIE_IT_PASSWORD ?? '',
      ALEXANDRIE_CDN_URL: process.env.ALEXANDRIE_IT_CDN_URL ?? '',
      ALEXANDRIE_ALLOW_INSECURE_HTTP: 'true',
    });
    const r = await h.call('alexandrie_create_container', { kind: 'workspace', name: `mcp-it-${Date.now()}` });
    expect(r.isError, r.text).toBe(false);
    ws = r.data.id as string;
  });

  afterAll(async () => {
    if (ws) await h.call('alexandrie_delete_node', { id: ws, confirm: true });
    await h?.close();
  });

  it('runs a complete agent workflow', async () => {
    const cat = await h.call('alexandrie_create_container', { kind: 'category', name: 'Research', parent_id: ws });
    expect(cat.isError, cat.text).toBe(false);

    const doc = await h.call('alexandrie_create_document', {
      name: 'Findings',
      parent_id: cat.data.id,
      content: '# Findings\n\n## Summary\n\nTBD\n\n## Sources\n',
      tags: ['it-test'],
    });
    expect(doc.isError, doc.text).toBe(false);

    const read = await h.call('alexandrie_get_node', { id: doc.data.id });
    expect(read.data.content).toContain('## Summary');

    const edit = await h.call('alexandrie_edit_content', {
      id: doc.data.id,
      expected_updated_timestamp: read.data.updated_timestamp,
      operations: [
        { type: 'replace_section', heading: 'Summary', text: 'MCP integration works with $E=mc^2$.' },
        { type: 'append', text: '- https://github.com/Smaug6739/Alexandrie' },
      ],
    });
    expect(edit.isError, edit.text).toBe(false);

    const html = await h.call('alexandrie_get_node', { id: doc.data.id, format: 'html' });
    expect(html.data.content).toContain('katex');

    const search = await h.call('alexandrie_search', { query: 'integration works', scope_id: ws });
    expect((search.data.results as { id: string }[]).some(r => r.id === doc.data.id)).toBe(true);

    const card = await h.call('alexandrie_kanban_create_card', { board_id: ws, column: 'To Do', name: 'Ship it' });
    expect(card.isError, card.text).toBe(false);
    const moved = await h.call('alexandrie_kanban_move_card', { board_id: ws, card_id: card.data.card_id, column: 'Done' });
    expect(moved.isError, moved.text).toBe(false);

    const tree = await h.call('alexandrie_get_tree', { root_id: ws });
    expect(tree.text).toContain('Findings');
    expect(tree.text).toContain('Ship it');

    if (process.env.ALEXANDRIE_IT_SHARE_WITH) {
      const share = await h.call('alexandrie_share_node', { node_id: ws, user: process.env.ALEXANDRIE_IT_SHARE_WITH, level: 'read' });
      expect(share.isError, share.text).toBe(false);
    }

    if (process.env.ALEXANDRIE_IT_CDN_URL) {
      const up = await h.call('alexandrie_upload_file', { filename: 'data.csv', mime_type: 'text/csv', content_text: 'a,b\n1,2', parent_id: ws });
      expect(up.isError, up.text).toBe(false);
      const file = await h.call('alexandrie_get_file', { id: up.data.id, download: true });
      expect(file.data.text).toBe('a,b\n1,2');
    }

    const dry = await h.call('alexandrie_delete_node', { id: cat.data.id });
    expect(dry.data.dry_run).toBe(true);
  });
});

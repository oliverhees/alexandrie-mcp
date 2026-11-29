import { afterEach, describe, expect, it } from 'vitest';
import { createFakeAlexandrie } from './helpers/fake-alexandrie.js';
import { connect, type Harness } from './helpers/harness.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

describe('tool exposure', () => {
  it('exposes the default toolsets and hides admin', async () => {
    h = await connect(createFakeAlexandrie().fetch);
    const names = (await h.client.listTools()).tools.map(t => t.name);
    expect(names).toContain('alexandrie_create_document');
    expect(names).toContain('alexandrie_delete_node');
    expect(names).not.toContain('alexandrie_admin_stats');
    for (const t of (await h.client.listTools()).tools) {
      expect(t.annotations?.readOnlyHint).toBeTypeOf('boolean');
      expect(t.description!.length).toBeGreaterThan(30);
    }
  });

  it('read-only mode only exposes read tools', async () => {
    h = await connect(createFakeAlexandrie().fetch, { ALEXANDRIE_READ_ONLY: 'true', ALEXANDRIE_TOOLSETS: 'all' });
    const tools = (await h.client.listTools()).tools;
    expect(tools.every(t => t.annotations?.readOnlyHint === true)).toBe(true);
    expect(tools.map(t => t.name)).toContain('alexandrie_admin_stats');
    expect((await h.client.listPrompts()).prompts.map(p => p.name)).toEqual(['alexandrie_ask_knowledge_base']);
  });

  it('can disable destructive tools only', async () => {
    h = await connect(createFakeAlexandrie().fetch, { ALEXANDRIE_ALLOW_DESTRUCTIVE: 'false' });
    const names = (await h.client.listTools()).tools.map(t => t.name);
    expect(names).not.toContain('alexandrie_delete_node');
    expect(names).not.toContain('alexandrie_revoke_permission');
    expect(names).toContain('alexandrie_update_node');
  });
});

describe('document workflow', () => {
  it('creates, reads, edits and deletes with dry run', async () => {
    const fake = createFakeAlexandrie();
    h = await connect(fake.fetch);

    const ws = await h.call('alexandrie_create_container', { kind: 'workspace', name: 'WS' });
    expect(ws.isError).toBe(false);
    const doc = await h.call('alexandrie_create_document', {
      name: 'Doc',
      parent_id: ws.data.id,
      content: '# A\n\n**bold**',
      tags: ['x', 'y'],
    });
    expect(doc.data.app_url).toBe(`https://notes.example.com/dashboard/docs/${doc.data.id}`);

    // content_compiled is generated and accessibility defaulted
    const post = fake.state.calls.find(c => c.method === 'POST' && c.path === '/nodes' && (c.body as any).role === 3)!.body as any;
    expect(post.content_compiled).toContain('<strong>bold</strong>');
    expect(post.accessibility).toBe(1);
    expect(post.tags).toBe('x,y');

    const read = await h.call('alexandrie_get_node', { id: doc.data.id });
    expect(read.data.content).toBe('# A\n\n**bold**');
    expect(read.data.outline).toEqual([{ level: 1, title: 'A', line: 1 }]);

    const edit = await h.call('alexandrie_edit_content', {
      id: doc.data.id,
      expected_updated_timestamp: read.data.updated_timestamp,
      operations: [{ type: 'append', text: 'more' }],
    });
    expect(edit.isError).toBe(false);

    // PUT must be a full record (backend replaces everything)
    const put = fake.state.calls.filter(c => c.method === 'PUT').at(-1)!.body as any;
    expect(put).toMatchObject({ name: 'Doc', user_id: fake.user.id, parent_id: ws.data.id, tags: 'x,y', accessibility: 1 });
    expect(put.content_compiled).toContain('<p data-source-line="4">more</p>');
    expect(put.permissions).toBeUndefined();

    // stale timestamp → conflict, nothing written
    const puts = fake.state.calls.filter(c => c.method === 'PUT').length;
    const stale = await h.call('alexandrie_update_node', { id: doc.data.id, name: 'X', expected_updated_timestamp: 1 });
    expect(stale.isError).toBe(true);
    expect(stale.text).toMatch(/modified since you read it/);
    expect(fake.state.calls.filter(c => c.method === 'PUT').length).toBe(puts);

    const upd = await h.call('alexandrie_update_node', {
      id: doc.data.id,
      add_tags: ['z'],
      remove_tags: ['X'],
      visibility: 'published',
      pinned: true,
    });
    expect(upd.data.node).toMatchObject({ tags: ['y', 'z'], visibility: 'published', pinned: true });
    expect((upd.data.node as any).public_url).toBe(`https://notes.example.com/doc/${doc.data.id}`);

    const dry = await h.call('alexandrie_delete_node', { id: ws.data.id });
    expect(dry.data).toMatchObject({ dry_run: true, descendants_deleted: 1 });
    expect(fake.state.nodes.size).toBe(2);
    const del = await h.call('alexandrie_delete_node', { id: ws.data.id, confirm: true });
    expect(del.data.deleted).toBe(true);
    expect(fake.state.nodes.size).toBe(0);
  });

  it('validates input before calling the API', async () => {
    const fake = createFakeAlexandrie();
    h = await connect(fake.fetch);
    const r = await h.call('alexandrie_create_document', { name: 'x'.repeat(51) });
    expect(r.isError).toBe(true);
    const bad = await h.call('alexandrie_get_node', { id: '../etc/passwd' });
    expect(bad.isError).toBe(true);
    expect(fake.state.calls.filter(c => c.path.includes('passwd'))).toHaveLength(0);
  });

  it('reports when the parent could not be used', async () => {
    h = await connect(createFakeAlexandrie().fetch);
    const r = await h.call('alexandrie_create_document', { name: 'Doc', parent_id: '999999999999999999' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/NOT inside parent/);
  });

  it('paginates long content', async () => {
    h = await connect(createFakeAlexandrie().fetch);
    const doc = await h.call('alexandrie_create_document', { name: 'Long', content: 'a'.repeat(2500) });
    const p1 = await h.call('alexandrie_get_node', { id: doc.data.id, max_chars: 1000 });
    expect(p1.data).toMatchObject({ truncated: true, next_offset: 1000, content_length: 2500 });
    const p3 = await h.call('alexandrie_get_node', { id: doc.data.id, max_chars: 1000, offset: 2000 });
    expect(p3.data).toMatchObject({ truncated: false, next_offset: null });
    expect((p3.data.content as string).length).toBe(500);
  });

  it('prevents moving a node into its own descendant', async () => {
    h = await connect(createFakeAlexandrie().fetch);
    const a = await h.call('alexandrie_create_container', { kind: 'workspace', name: 'A' });
    const b = await h.call('alexandrie_create_container', { kind: 'category', name: 'B', parent_id: a.data.id });
    const r = await h.call('alexandrie_move_node', { id: a.data.id, new_parent_id: b.data.id });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/descendants/);
  });
});

describe('discovery', () => {
  it('renders tree, lists, searches and tags', async () => {
    h = await connect(createFakeAlexandrie().fetch);
    const ws = await h.call('alexandrie_create_container', { kind: 'workspace', name: 'Projects' });
    await h.call('alexandrie_create_document', { name: 'Alpha', parent_id: ws.data.id, content: 'needle here', tags: ['ki'] });
    await h.call('alexandrie_create_document', { name: 'Beta', parent_id: ws.data.id, tags: ['ki', 'web'] });

    const tree = await h.call('alexandrie_get_tree');
    expect(tree.text).toContain('[workspace] Projects');
    expect(tree.text).toContain('  - [document] Alpha');

    const list = await h.call('alexandrie_list_nodes', { roles: ['document'], tag: 'web' });
    expect((list.data.nodes as any[]).map(n => n.name)).toEqual(['Beta']);

    const s = await h.call('alexandrie_search', { query: 'needle', scope_id: ws.data.id });
    expect((s.data.results as any[])[0].name).toBe('Alpha');

    const tags = await h.call('alexandrie_list_tags');
    expect(tags.data.tags).toEqual([
      { tag: 'ki', count: 2 },
      { tag: 'web', count: 1 },
    ]);

    const sub = await h.call('alexandrie_read_subtree', { root_id: ws.data.id });
    expect(sub.data.total_documents).toBe(2);

    const who = await h.call('alexandrie_whoami');
    expect((who.data.user as any).username).toBe('bot');
  });

  it('serves resources', async () => {
    h = await connect(createFakeAlexandrie().fetch);
    const doc = await h.call('alexandrie_create_document', { name: 'R', content: 'body', tags: ['t'] });
    const r = await h.client.readResource({ uri: `alexandrie://node/${doc.data.id}` });
    expect((r.contents[0] as { text: string }).text).toMatch(/^---\nid: "\d+"\ntitle: "R"/);
    const tree = await h.client.readResource({ uri: 'alexandrie://tree' });
    expect((tree.contents[0] as { text: string }).text).toContain('[document] R');
  });
});

describe('kanban', () => {
  it('creates cards, moves them and manages columns', async () => {
    const fake = createFakeAlexandrie();
    h = await connect(fake.fetch);
    const ws = await h.call('alexandrie_create_container', { kind: 'workspace', name: 'Board' });
    const card = await h.call('alexandrie_kanban_create_card', { board_id: ws.data.id, column: 'to do', name: 'Task' });
    expect(card.isError).toBe(false);
    await h.call('alexandrie_kanban_manage_columns', { board_id: ws.data.id, action: 'add', title: 'QA', position: 0 });
    await h.call('alexandrie_kanban_move_card', { board_id: ws.data.id, card_id: card.data.card_id, column: 'QA' });
    await h.call('alexandrie_kanban_assign', { board_id: ws.data.id, card_id: card.data.card_id, user: 'alice' });
    const board = await h.call('alexandrie_kanban_get_board', { board_id: ws.data.id });
    const cols = board.data.columns as any[];
    expect(cols[0]).toMatchObject({ title: 'QA', order: 0 });
    expect(cols[0].cards[0]).toMatchObject({ name: 'Task', assignees: [fake.other.id] });

    const del = await h.call('alexandrie_kanban_manage_columns', { board_id: ws.data.id, action: 'delete', column: 'QA', move_cards_to: 'Done' });
    expect(del.isError).toBe(false);
    const after = await h.call('alexandrie_kanban_get_board', { board_id: ws.data.id });
    expect((after.data.columns as any[]).find(c => c.title === 'Done').cards).toHaveLength(1);

    // metadata keys other than kanban survive
    const stored = fake.state.nodes.get(ws.data.id as string)!;
    expect((stored.metadata as any).kanban.columns).toHaveLength(4);
  });
});

describe('sharing', () => {
  it('shares by username and revokes', async () => {
    const fake = createFakeAlexandrie();
    h = await connect(fake.fetch);
    const ws = await h.call('alexandrie_create_container', { kind: 'workspace', name: 'Shared' });
    const share = await h.call('alexandrie_share_node', { node_id: ws.data.id, user: 'alice', level: 'write' });
    expect(share.data.permission).toMatchObject({ user_id: fake.other.id, level: 'write' });
    const list = await h.call('alexandrie_list_permissions', { node_id: ws.data.id });
    expect(list.data.count).toBe(1);
    const permId = (list.data.permissions as any[])[0].id;
    const noConfirm = await h.call('alexandrie_revoke_permission', { node_id: ws.data.id, permission_id: permId });
    expect(noConfirm.isError).toBe(true);
    await h.call('alexandrie_revoke_permission', { node_id: ws.data.id, permission_id: permId, confirm: true });
    expect(fake.state.permissions).toHaveLength(0);
  });

  it('reports unknown users', async () => {
    h = await connect(createFakeAlexandrie().fetch);
    const r = await h.call('alexandrie_find_user', { query: 'nobody' });
    expect(r.data.count).toBe(0);
  });
});

describe('uploads', () => {
  it('sanitizes the filename and enforces limits', async () => {
    const fake = createFakeAlexandrie();
    h = await connect(fake.fetch, { ALEXANDRIE_MAX_UPLOAD_BYTES: '1024' });
    const both = await h.call('alexandrie_upload_file', { filename: 'a.txt', mime_type: 'text/plain' });
    expect(both.text).toMatch(/exactly one/);
    const big = await h.call('alexandrie_upload_file', { filename: 'a.txt', mime_type: 'text/plain', content_text: 'x'.repeat(2000) });
    expect(big.text).toMatch(/limit/);
    const badMime = await h.call('alexandrie_upload_file', { filename: 'a.exe', mime_type: 'application/x-msdownload', content_base64: 'AA==' });
    expect(badMime.isError).toBe(true);
    await h.call('alexandrie_upload_file', { filename: '../../etc/a.txt', mime_type: 'text/plain', content_text: 'hi' });
    const form = fake.state.calls.find(c => c.path === '/resources')!.body as FormData;
    expect((form.get('file') as File).name).toBe('a.txt');
  });
});

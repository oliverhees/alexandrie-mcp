import { z } from 'zod';
import { ToolInputError } from '../alexandrie/errors.js';
import { ACCESSIBILITY_BY_NAME, ROLE_BY_NAME, type AlexandrieNode, type KanbanData } from '../alexandrie/types.js';
import { columnOfCard, nextColumnId, readKanban, resolveColumn, sortedColumns, withKanban, type BoardView } from '../services/kanban.js';
import { LIMITS } from '../services/nodes.js';
import { formatTags, iso, parseTags } from '../services/tree.js';
import { defineTool, idSchema, ok, tagsSchema, type ToolContext } from './registry.js';
import { resolveUser } from './sharing.js';

async function loadBoard(ctx: ToolContext, boardId: string, signal: AbortSignal) {
  const [{ node: container }, { nodes }] = await Promise.all([ctx.nodes.get(boardId, signal), ctx.nodes.listAll(signal)]);
  if (container.role === 4) throw new ToolInputError('a file cannot hold a Kanban board');
  const cards = nodes.filter(n => n.parent_id === boardId && n.role === ROLE_BY_NAME.document);
  return { container, cards, data: readKanban(container) };
}

function view(container: AlexandrieNode, cards: AlexandrieNode[], data: KanbanData): BoardView {
  return {
    board_id: container.id,
    board_name: container.name,
    columns: sortedColumns(data).map(c => ({
      ...c,
      cards: cards
        .filter(card => columnOfCard(data, card.id) === c.id)
        .map(card => ({
          id: card.id,
          name: card.name,
          tags: parseTags(card.tags),
          assignees: data.users[card.id] ?? [],
          updated_at: iso(card.updated_timestamp),
        })),
    })),
  };
}

async function save(ctx: ToolContext, container: AlexandrieNode, data: KanbanData, signal: AbortSignal) {
  // Drop stale card references to keep metadata small.
  return ctx.nodes.update(container.id, { metadata: withKanban(container, data) }, { signal, current: container });
}

const boardId = idSchema.describe('Id of the workspace/category whose child documents form the board');
const columnRef = z.string().min(1).describe('Column id or exact title (case-insensitive)');

export const getBoard = defineTool({
  name: 'alexandrie_kanban_get_board',
  title: 'Get Kanban board',
  description:
    'Shows the Kanban board of a workspace/category: columns (Backlog, To Do, … or custom) with their cards. Cards are the direct child documents of the container; cards without a column are shown in the first column.',
  toolset: 'kanban',
  kind: 'read',
  input: { board_id: boardId },
  handler: async (args, ctx, { signal }) => {
    const { container, cards, data } = await loadBoard(ctx, args.board_id, signal);
    const v = view(container, cards, data);
    const text = v.columns
      .map(c => `## ${c.title} (id:${c.id}, ${c.cards.length})\n${c.cards.map(k => `- ${k.name} (id:${k.id})`).join('\n')}`)
      .join('\n\n');
    return ok({ ...v } as Record<string, unknown>, text);
  },
});

export const createCard = defineTool({
  name: 'alexandrie_kanban_create_card',
  title: 'Create Kanban card',
  description: 'Creates a new document as a card in the given column of a board (task, ticket, idea …).',
  toolset: 'kanban',
  kind: 'write',
  input: {
    board_id: boardId,
    column: columnRef,
    name: z.string().trim().min(1).max(LIMITS.name),
    content: z.string().default(''),
    description: z.string().max(LIMITS.description).optional(),
    tags: tagsSchema.optional(),
  },
  handler: async (args, ctx, { signal }) => {
    const { container, data } = await loadBoard(ctx, args.board_id, signal);
    const col = resolveColumn(data, args.column);
    const card = await ctx.nodes.create(
      {
        role: ROLE_BY_NAME.document,
        name: args.name,
        content: args.content,
        description: args.description,
        tags: args.tags ? formatTags(args.tags) : undefined,
        parent_id: container.id,
        accessibility: ACCESSIBILITY_BY_NAME.private,
      },
      signal,
    );
    data.cardColumns[card.id] = col.id;
    await save(ctx, container, data, signal);
    return ok({ card_id: card.id, name: card.name, column: col }, `Card "${card.name}" created in "${col.title}".`);
  },
});

export const moveCard = defineTool({
  name: 'alexandrie_kanban_move_card',
  title: 'Move Kanban card',
  description: 'Moves a card (child document) to another column, e.g. from "To Do" to "In Progress" or "Done".',
  toolset: 'kanban',
  kind: 'write',
  idempotent: true,
  input: { board_id: boardId, card_id: idSchema, column: columnRef },
  handler: async (args, ctx, { signal }) => {
    const { container, cards, data } = await loadBoard(ctx, args.board_id, signal);
    if (!cards.some(c => c.id === args.card_id)) {
      throw new ToolInputError(
        `document ${args.card_id} is not a direct child of board ${args.board_id}; move it there first with alexandrie_move_node`,
      );
    }
    const from = columnOfCard(data, args.card_id);
    const col = resolveColumn(data, args.column);
    data.cardColumns[args.card_id] = col.id;
    await save(ctx, container, data, signal);
    return ok({ card_id: args.card_id, from_column: from ?? null, to_column: col }, `Card moved to "${col.title}".`);
  },
});

export const manageColumns = defineTool({
  name: 'alexandrie_kanban_manage_columns',
  title: 'Manage Kanban columns',
  description:
    'Adds, renames, recolors, reorders or deletes columns of a board. When deleting, cards of that column are moved to move_cards_to (or the first remaining column).',
  toolset: 'kanban',
  kind: 'write',
  input: {
    board_id: boardId,
    action: z.enum(['add', 'rename', 'recolor', 'reorder', 'delete']),
    column: columnRef.optional().describe('Column to change (not needed for add)'),
    title: z.string().trim().min(1).max(60).optional().describe('Title for add/rename'),
    color: z.number().int().min(0).max(9).optional().describe('Palette color for add/recolor'),
    position: z.number().int().min(0).optional().describe('0-based target position for add/reorder'),
    move_cards_to: columnRef.optional().describe('For delete: where to move the cards'),
  },
  handler: async (args, ctx, { signal }) => {
    const { container, data } = await loadBoard(ctx, args.board_id, signal);
    const need = (v: string | undefined, f: string): string => {
      if (!v) throw new ToolInputError(`"${f}" is required for action ${args.action}`);
      return v;
    };
    const reindex = (cols = sortedColumns(data)) => cols.forEach((c, i) => (c.order = i));

    switch (args.action) {
      case 'add': {
        const col = { id: nextColumnId(data), title: need(args.title, 'title'), color: args.color ?? 1, order: 0 };
        const cols = sortedColumns(data);
        cols.splice(Math.min(args.position ?? cols.length, cols.length), 0, col);
        data.columns = cols;
        reindex(cols);
        break;
      }
      case 'rename':
        resolveColumn(data, need(args.column, 'column')).title = need(args.title, 'title');
        break;
      case 'recolor':
        if (args.color === undefined) throw new ToolInputError('"color" is required for recolor');
        resolveColumn(data, need(args.column, 'column')).color = args.color;
        break;
      case 'reorder': {
        if (args.position === undefined) throw new ToolInputError('"position" is required for reorder');
        const col = resolveColumn(data, need(args.column, 'column'));
        const cols = sortedColumns(data).filter(c => c !== col);
        cols.splice(Math.min(args.position, cols.length), 0, col);
        reindex(cols);
        break;
      }
      case 'delete': {
        const col = resolveColumn(data, need(args.column, 'column'));
        if (data.columns.length <= 1) throw new ToolInputError('a board needs at least one column');
        data.columns = data.columns.filter(c => c !== col);
        const target = args.move_cards_to ? resolveColumn(data, args.move_cards_to) : sortedColumns(data)[0]!;
        for (const [card, colId] of Object.entries(data.cardColumns)) if (colId === col.id) data.cardColumns[card] = target.id;
        reindex();
        break;
      }
    }
    await save(ctx, container, data, signal);
    return ok({ board_id: container.id, columns: sortedColumns(data) }, `Board updated (${args.action}).`);
  },
});

export const assignCard = defineTool({
  name: 'alexandrie_kanban_assign',
  title: 'Assign / unassign Kanban card',
  description: 'Assigns a user (id or username) to a card, or removes the assignment.',
  toolset: 'kanban',
  kind: 'write',
  idempotent: true,
  input: {
    board_id: boardId,
    card_id: idSchema,
    user: z.string().min(1).describe('User id or exact username'),
    action: z.enum(['assign', 'unassign']).default('assign'),
  },
  handler: async (args, ctx, { signal }) => {
    const { container, cards, data } = await loadBoard(ctx, args.board_id, signal);
    if (!cards.some(c => c.id === args.card_id)) throw new ToolInputError(`document ${args.card_id} is not a card on board ${args.board_id}`);
    const user = await resolveUser(ctx, args.user, signal);
    const list = new Set(data.users[args.card_id] ?? []);
    if (args.action === 'assign') list.add(user.id);
    else list.delete(user.id);
    if (list.size) data.users[args.card_id] = [...list];
    else delete data.users[args.card_id];
    await save(ctx, container, data, signal);
    return ok({ card_id: args.card_id, assignees: [...list] }, `${args.action === 'assign' ? 'Assigned' : 'Unassigned'} ${user.username}.`);
  },
});

export const kanbanTools = [getBoard, createCard, moveCard, manageColumns, assignCard];

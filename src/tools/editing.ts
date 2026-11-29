import { z } from 'zod';
import { ToolInputError } from '../alexandrie/errors.js';
import { ACCESSIBILITY_BY_NAME, ORDER_PINNED, PUBLIC_ACCESS_BY_NAME, ROLE_BY_NAME, ROLE_NAMES, type AlexandrieNode } from '../alexandrie/types.js';
import { applyContentOperations } from '../services/content-edit.js';
import { readKanban, resolveColumn, withKanban } from '../services/kanban.js';
import { LIMITS, nodeLinks, type NodePatch } from '../services/nodes.js';
import { descendants, formatTags, parseTags } from '../services/tree.js';
import { describeNode } from './discovery.js';
import { defineTool, expectedTimestampSchema, idSchema, ok, tagsSchema, visibilitySchema, type ToolContext } from './registry.js';

const THEMES = ['alexandrie', 'modern', 'academic', 'material', 'minimal', 'terminal'] as const;

const nameSchema = z.string().trim().min(1).max(LIMITS.name).describe(`Title (max ${LIMITS.name} characters)`);
const descriptionSchema = z.string().max(LIMITS.description).describe(`Short summary (max ${LIMITS.description} characters)`);
const colorSchema = z.number().int().min(-1).max(9).describe('-1 default, 0 none, 1-9 app palette colors');
const iconSchema = z.string().max(500).describe('Icon name or emoji');

function contentLimit(ctx: ToolContext, content: string | undefined): void {
  if (content !== undefined && content.length > ctx.config.safety.maxContentChars * 10) {
    throw new ToolInputError(`content is too large (${content.length} chars)`);
  }
}

function created(node: AlexandrieNode, ctx: ToolContext, what: string) {
  return ok(
    {
      id: node.id,
      name: node.name,
      role: ROLE_NAMES[node.role],
      parent_id: node.parent_id ?? null,
      updated_timestamp: node.updated_timestamp,
      ...nodeLinks(node, ctx.config.alexandrie.frontendUrl),
    },
    `${what} "${node.name}" created (id:${node.id}).`,
  );
}

export const createDocument = defineTool({
  name: 'alexandrie_create_document',
  title: 'Create document',
  description:
    'Creates a Markdown document. Alexandrie Markdown supports GFM, tables, task lists (- [ ]), LaTeX ($…$, $$…$$), mermaid code blocks, ::: containers (info, warning, …), ==mark==, footnotes and internal links (#<document-id>). Put it inside a workspace/category/document via parent_id (use alexandrie_get_tree to find one). Optionally place it directly into a Kanban column of its parent.',
  toolset: 'nodes',
  kind: 'write',
  input: {
    name: nameSchema,
    content: z.string().default('').describe('Markdown body'),
    parent_id: idSchema.optional().describe('Workspace, category or document to create it in'),
    description: descriptionSchema.optional(),
    tags: tagsSchema.optional(),
    visibility: visibilitySchema.default('private'),
    theme: z.enum(THEMES).optional(),
    icon: iconSchema.optional(),
    kanban_column: z.string().optional().describe("Column id or title on the parent's Kanban board to put the new document in"),
  },
  handler: async (args, ctx, { signal }) => {
    contentLimit(ctx, args.content);
    if (args.kanban_column && !args.parent_id) throw new ToolInputError('kanban_column requires parent_id (the board container)');
    const node = await ctx.nodes.create(
      {
        role: ROLE_BY_NAME.document,
        name: args.name,
        content: args.content,
        parent_id: args.parent_id,
        description: args.description,
        tags: args.tags ? formatTags(args.tags) : undefined,
        accessibility: ACCESSIBILITY_BY_NAME[args.visibility],
        theme: args.theme,
        icon: args.icon,
      },
      signal,
    );
    if (args.kanban_column && args.parent_id) {
      const parent = (await ctx.nodes.get(args.parent_id, signal)).node;
      const board = readKanban(parent);
      const col = resolveColumn(board, args.kanban_column);
      board.cardColumns[node.id] = col.id;
      await ctx.nodes.update(parent.id, { metadata: withKanban(parent, board) }, { signal, current: parent });
    }
    return created(node, ctx, 'Document');
  },
});

export const createContainer = defineTool({
  name: 'alexandrie_create_container',
  title: 'Create team / workspace / category',
  description:
    'Creates an organizational node: "workspace" (top-level area, can hold a Kanban board), "category" (folder inside a workspace) or "team" (shared space for several users).',
  toolset: 'nodes',
  kind: 'write',
  input: {
    kind: z.enum(['workspace', 'category', 'team']),
    name: nameSchema,
    parent_id: idSchema.optional().describe('Parent node (e.g. the workspace for a category)'),
    description: descriptionSchema.optional(),
    content: z.string().optional().describe('Optional Markdown shown on the container page (e.g. a README)'),
    tags: tagsSchema.optional(),
    color: colorSchema.optional(),
    icon: iconSchema.optional(),
  },
  handler: async (args, ctx, { signal }) => {
    contentLimit(ctx, args.content);
    const node = await ctx.nodes.create(
      {
        role: ROLE_BY_NAME[args.kind],
        name: args.name,
        parent_id: args.parent_id,
        description: args.description,
        content: args.content,
        tags: args.tags ? formatTags(args.tags) : undefined,
        color: args.color,
        icon: args.icon,
      },
      signal,
    );
    return created(node, ctx, args.kind[0]!.toUpperCase() + args.kind.slice(1));
  },
});

export const updateNode = defineTool({
  name: 'alexandrie_update_node',
  title: 'Update node properties / replace content',
  description:
    'Updates properties of any node (rename, description, tags, visibility/publishing, pin, theme, icon, color) and optionally replaces the whole Markdown content. Only the fields you pass change. For small text changes prefer alexandrie_edit_content.',
  toolset: 'nodes',
  kind: 'write',
  idempotent: true,
  input: {
    id: idSchema,
    name: nameSchema.optional(),
    description: descriptionSchema.nullable().optional().describe('null clears it'),
    tags: tagsSchema.optional().describe('Replaces all tags'),
    add_tags: tagsSchema.optional(),
    remove_tags: tagsSchema.optional(),
    content: z.string().optional().describe('Replaces the entire Markdown body'),
    visibility: visibilitySchema.optional(),
    public_access: z
      .enum(['view', 'edit'])
      .optional()
      .describe('For published nodes: whether link visitors may only view or also edit. "edit" is risky.'),
    pinned: z.boolean().optional(),
    theme: z.enum(THEMES).optional(),
    icon: iconSchema.nullable().optional(),
    color: colorSchema.optional(),
    display: z.enum(['list', 'grid']).optional().describe('Display mode of containers'),
    expected_updated_timestamp: expectedTimestampSchema,
  },
  handler: async (args, ctx, { signal }) => {
    contentLimit(ctx, args.content);
    const current = (await ctx.nodes.get(args.id, signal)).node;
    const patch: NodePatch = {
      name: args.name,
      content: args.content,
      theme: args.theme,
      color: args.color,
    };
    if (args.description !== undefined) patch.description = args.description;
    if (args.icon !== undefined) patch.icon = args.icon;
    if (args.visibility) patch.accessibility = ACCESSIBILITY_BY_NAME[args.visibility];
    if (args.public_access) patch.access = PUBLIC_ACCESS_BY_NAME[args.public_access];
    if (args.pinned !== undefined) patch.order = args.pinned ? ORDER_PINNED : 0;
    if (args.display) patch.display = args.display === 'list' ? 1 : 2;
    if (args.tags || args.add_tags || args.remove_tags) {
      let tags = args.tags ?? parseTags(current.tags);
      if (args.add_tags) tags = [...tags, ...args.add_tags];
      if (args.remove_tags) {
        const rm = new Set(args.remove_tags.map(t => t.toLowerCase()));
        tags = tags.filter(t => !rm.has(t.toLowerCase()));
      }
      patch.tags = formatTags(tags);
    }
    const changed = Object.entries(patch)
      .filter(([, v]) => v !== undefined)
      .map(([k]) => k);
    if (!changed.length) throw new ToolInputError('nothing to update – pass at least one field');
    const updated = await ctx.nodes.update(args.id, patch, { signal, current, expectedUpdatedTimestamp: args.expected_updated_timestamp });
    return ok({ updated_fields: changed, node: describeNode(updated, ctx) }, `Node ${args.id} updated.`);
  },
});

const operationSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('append'), text: z.string().min(1).describe('Markdown appended at the end') }),
  z.object({ type: z.literal('prepend'), text: z.string().min(1).describe('Markdown inserted at the beginning') }),
  z.object({
    type: z.literal('replace'),
    find: z.string().min(1).describe('Exact text to find (case-sensitive)'),
    replace: z.string().describe('Replacement text (empty string deletes)'),
    expected_count: z.number().int().min(1).optional().describe('Fail unless exactly this many matches exist (default 1)'),
    replace_all: z.boolean().optional().describe('Replace every occurrence regardless of count'),
  }),
  z.object({
    type: z.literal('insert_after_heading'),
    heading: z.string().min(1).describe('Heading text, e.g. "Notes" or "## Notes"'),
    text: z.string().min(1),
  }),
  z.object({
    type: z.literal('replace_section'),
    heading: z.string().min(1),
    text: z.string().describe('New body of the section (heading is kept)'),
  }),
  z.object({ type: z.literal('delete_section'), heading: z.string().min(1).describe('Removes the heading and its body') }),
]);

export const editContent = defineTool({
  name: 'alexandrie_edit_content',
  title: 'Edit document content (surgical)',
  description:
    "Applies one or more precise edits to a document's Markdown without resending the whole text: append, prepend, exact find/replace, insert after a heading, replace or delete a section. All operations succeed or none is saved. Ideal for logs, journals, adding notes and fixing passages.",
  toolset: 'nodes',
  kind: 'write',
  input: {
    id: idSchema,
    operations: z.array(operationSchema).min(1).max(50),
    expected_updated_timestamp: expectedTimestampSchema,
  },
  handler: async (args, ctx, { signal }) => {
    const current = (await ctx.nodes.get(args.id, signal)).node;
    const before = current.content ?? '';
    const { content, applied } = applyContentOperations(before, args.operations);
    contentLimit(ctx, content);
    const updated = await ctx.nodes.update(args.id, { content }, { signal, current, expectedUpdatedTimestamp: args.expected_updated_timestamp });
    return ok(
      {
        id: updated.id,
        applied,
        length_before: before.length,
        length_after: content.length,
        updated_timestamp: updated.updated_timestamp,
      },
      `Applied ${applied.length} operation(s) to "${updated.name}".`,
    );
  },
});

export const moveNode = defineTool({
  name: 'alexandrie_move_node',
  title: 'Move node',
  description: 'Moves a node (with everything inside it) under a new parent, or to the top level with new_parent_id = null.',
  toolset: 'nodes',
  kind: 'write',
  idempotent: true,
  input: {
    id: idSchema,
    new_parent_id: idSchema.nullable().describe('Target parent id, or null for top level'),
  },
  handler: async (args, ctx, { signal }) => {
    if (args.new_parent_id) {
      const { nodes } = await ctx.nodes.listAll(signal);
      if (descendants(nodes, args.id).some(n => n.id === args.new_parent_id) || args.new_parent_id === args.id) {
        throw new ToolInputError('cannot move a node into itself or one of its descendants');
      }
    }
    const updated = await ctx.nodes.update(args.id, { parent_id: args.new_parent_id }, { signal });
    return ok({ id: updated.id, name: updated.name, parent_id: updated.parent_id ?? null }, `Moved "${updated.name}".`);
  },
});

export const duplicateNode = defineTool({
  name: 'alexandrie_duplicate_node',
  title: 'Duplicate node',
  description: 'Creates a copy of a node (content, description, tags, settings). Children are not copied. Useful for templates.',
  toolset: 'nodes',
  kind: 'write',
  input: {
    id: idSchema,
    name: nameSchema.optional().describe('Name of the copy (default: "<name> (copy)")'),
    parent_id: idSchema.nullable().optional().describe('Where to put the copy (default: same parent)'),
  },
  handler: async (args, ctx, { signal }) => {
    const src = (await ctx.nodes.get(args.id, signal)).node;
    if (src.role === 4) throw new ToolInputError('uploaded files cannot be duplicated');
    const suffix = ' (copy)';
    const name = args.name ?? (src.name.length + suffix.length <= LIMITS.name ? src.name + suffix : src.name);
    const node = await ctx.nodes.create(
      {
        role: src.role,
        name,
        parent_id: args.parent_id === undefined ? (src.parent_id ?? undefined) : (args.parent_id ?? undefined),
        description: src.description,
        tags: src.tags,
        content: src.content ?? undefined,
        accessibility: src.accessibility === 3 ? 1 : src.accessibility,
        theme: src.theme,
        icon: src.icon,
        color: src.color,
        display: src.display,
      },
      signal,
    );
    return created(node, ctx, 'Copy');
  },
});

export const deleteNode = defineTool({
  name: 'alexandrie_delete_node',
  title: 'Delete node (permanent)',
  description:
    'PERMANENTLY deletes a node and EVERYTHING inside it (documents, sub-categories, files). There is no trash. Call first without confirm to get a preview of what would be deleted, then call again with confirm=true.',
  toolset: 'nodes',
  kind: 'destructive',
  input: {
    id: idSchema,
    confirm: z.boolean().default(false).describe('Must be true to actually delete. Without it you get a dry-run preview.'),
  },
  handler: async (args, ctx, { signal }) => {
    const { nodes } = await ctx.nodes.listAll(signal);
    const target = nodes.find(n => n.id === args.id) ?? (await ctx.nodes.get(args.id, signal)).node;
    const desc = descendants(nodes, args.id);
    const preview = {
      id: target.id,
      name: target.name,
      role: ROLE_NAMES[target.role],
      descendants_deleted: desc.length,
      documents: desc.filter(n => n.role === 3).length,
      files: desc.filter(n => n.role === 4).length,
      sample: desc.slice(0, 20).map(n => `${ROLE_NAMES[n.role]}: ${n.name}`),
    };
    if (!args.confirm) {
      return ok({ dry_run: true, ...preview }, 'Dry run – nothing was deleted. Call again with confirm=true to delete permanently.');
    }
    await ctx.nodes.delete(args.id, signal);
    ctx.logger.warn('node deleted', { id: args.id, descendants: desc.length });
    return ok({ deleted: true, ...preview }, `Deleted "${target.name}" and ${desc.length} descendant(s).`);
  },
});

export const editingTools = [createDocument, createContainer, updateNode, editContent, moveNode, duplicateNode, deleteNode];

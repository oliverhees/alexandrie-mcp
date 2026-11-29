import { z } from 'zod';
import { ToolInputError } from '../alexandrie/errors.js';
import { PERMISSION_BY_NAME, PERMISSION_NAMES, type NodeInvitation, type Permission, type PublicUser } from '../alexandrie/types.js';
import { iso } from '../services/tree.js';
import { defineTool, idSchema, ok, type ToolContext } from './registry.js';

const levelSchema = z.enum(['read', 'write', 'admin']).describe('read = view, write = edit, admin = edit + manage sharing');

export async function findUsers(ctx: ToolContext, query: string, signal?: AbortSignal): Promise<PublicUser[]> {
  try {
    return (await ctx.client.get<PublicUser[] | null>(`/users/public/${encodeURIComponent(query)}`, { signal })) ?? [];
  } catch (err) {
    if ((err as { status?: number }).status === 404) return [];
    throw err;
  }
}

/** Resolve a user reference (numeric id or exact username/email) to a public user. */
export async function resolveUser(ctx: ToolContext, ref: string, signal?: AbortSignal): Promise<{ id: string; username: string }> {
  const trimmed = ref.trim().replace(/^@/, '');
  if (/^\d{10,20}$/.test(trimmed)) return { id: trimmed, username: trimmed };
  const users = await findUsers(ctx, trimmed, signal);
  const exact = users.filter(u => u.username.toLowerCase() === trimmed.toLowerCase());
  if (exact.length === 1) return { id: exact[0]!.id, username: exact[0]!.username };
  if (users.length === 1) return { id: users[0]!.id, username: users[0]!.username };
  if (!users.length) throw new ToolInputError(`no user found for "${ref}"`);
  throw new ToolInputError(`"${ref}" matches several users: ${users.map(u => `${u.username} (id:${u.id})`).join(', ')}`);
}

const formatPermission = (p: Permission) => ({
  id: p.id,
  node_id: p.node_id,
  user_id: p.user_id,
  level: PERMISSION_NAMES[p.permission] ?? p.permission,
  created_at: iso(p.created_timestamp),
});

export const findUser = defineTool({
  name: 'alexandrie_find_user',
  title: 'Find user',
  description: 'Looks up users by username or e-mail (public profile: id, username). Needed to share nodes or assign Kanban cards.',
  toolset: 'sharing',
  kind: 'read',
  input: { query: z.string().trim().min(2).max(100) },
  handler: async (args, ctx, { signal }) => {
    const users = await findUsers(ctx, args.query, signal);
    return ok({ count: users.length, users: users.map(u => ({ id: u.id, username: u.username })) });
  },
});

export const listPermissions = defineTool({
  name: 'alexandrie_list_permissions',
  title: 'List who has access',
  description: 'Lists the per-user permissions on a node (who can read/write/admin it).',
  toolset: 'sharing',
  kind: 'read',
  input: {
    node_id: idSchema,
    recursive: z.boolean().default(false).describe('Also include permissions inherited from ancestors'),
  },
  handler: async (args, ctx, { signal }) => {
    const perms = await ctx.nodes.listPermissions(args.node_id, args.recursive, signal);
    return ok({ node_id: args.node_id, count: perms.length, permissions: perms.map(formatPermission) });
  },
});

export const shareNode = defineTool({
  name: 'alexandrie_share_node',
  title: 'Share node with user',
  description: 'Grants a user access to a node and everything inside it. The account must be owner/admin of the node.',
  toolset: 'sharing',
  kind: 'write',
  input: {
    node_id: idSchema,
    user: z.string().min(1).describe('User id or exact username/e-mail'),
    level: levelSchema.default('read'),
  },
  handler: async (args, ctx, { signal }) => {
    const user = await resolveUser(ctx, args.user, signal);
    const perm = await ctx.client.post<Permission>(`/nodes/${encodeURIComponent(args.node_id)}/permissions`, {
      json: { node_id: args.node_id, user_id: user.id, permission: PERMISSION_BY_NAME[args.level] },
      signal,
    });
    return ok({ permission: perm ? formatPermission(perm) : null, user }, `Shared with ${user.username} (${args.level}).`);
  },
});

export const updatePermission = defineTool({
  name: 'alexandrie_update_permission',
  title: 'Change access level',
  description: 'Changes the level of an existing permission (ids from alexandrie_list_permissions).',
  toolset: 'sharing',
  kind: 'write',
  idempotent: true,
  input: { node_id: idSchema, permission_id: idSchema, level: levelSchema },
  handler: async (args, ctx, { signal }) => {
    await ctx.client.patch(`/nodes/${encodeURIComponent(args.node_id)}/permissions/${encodeURIComponent(args.permission_id)}`, {
      json: { permission: PERMISSION_BY_NAME[args.level] },
      signal,
    });
    return ok({ permission_id: args.permission_id, level: args.level }, 'Permission updated.');
  },
});

export const revokePermission = defineTool({
  name: 'alexandrie_revoke_permission',
  title: 'Revoke access',
  description: "Removes a user's permission on a node. Requires confirm=true.",
  toolset: 'sharing',
  kind: 'destructive',
  idempotent: true,
  input: { node_id: idSchema, permission_id: idSchema, confirm: z.literal(true).describe('Must be true') },
  handler: async (args, ctx, { signal }) => {
    await ctx.client.delete(`/nodes/${encodeURIComponent(args.node_id)}/permissions/${encodeURIComponent(args.permission_id)}`, { signal });
    return ok({ permission_id: args.permission_id, revoked: true }, 'Access revoked.');
  },
});

export const manageInvitations = defineTool({
  name: 'alexandrie_manage_invitations',
  title: 'Manage invitation codes',
  description:
    'Lists, creates or deletes invitation codes for a node. Anyone with an Alexandrie account and the code can join the node with the given level – treat codes like passwords.',
  toolset: 'sharing',
  kind: 'write',
  input: {
    node_id: idSchema,
    action: z.enum(['list', 'create', 'delete']),
    level: levelSchema.optional().describe('For create (default read)'),
    invitation_id: idSchema.optional().describe('For delete'),
  },
  handler: async (args, ctx, { signal }) => {
    const base = `/nodes/${encodeURIComponent(args.node_id)}/invitations`;
    const fmt = (i: NodeInvitation) => ({
      id: i.id,
      code: i.invitation_code,
      level: PERMISSION_NAMES[i.permission_level] ?? i.permission_level,
      created_at: iso(i.created_timestamp),
    });
    if (args.action === 'list') {
      const list = (await ctx.client.get<NodeInvitation[] | null>(base, { signal })) ?? [];
      return ok({ node_id: args.node_id, invitations: list.map(fmt) });
    }
    if (args.action === 'create') {
      const inv = await ctx.client.post<NodeInvitation>(base, { json: { permission_level: PERMISSION_BY_NAME[args.level ?? 'read'] }, signal });
      return ok({ invitation: fmt(inv) }, 'Invitation created.');
    }
    if (!args.invitation_id) throw new ToolInputError('invitation_id is required for delete');
    if (!ctx.config.safety.allowDestructive) throw new ToolInputError('deleting invitations is disabled (ALEXANDRIE_ALLOW_DESTRUCTIVE=false)');
    await ctx.client.delete(`${base}/${encodeURIComponent(args.invitation_id)}`, { signal });
    return ok({ invitation_id: args.invitation_id, deleted: true }, 'Invitation deleted.');
  },
});

export const joinInvitation = defineTool({
  name: 'alexandrie_join_invitation',
  title: 'Join via invitation code',
  description: 'Uses an invitation code to gain access to a node shared by someone else.',
  toolset: 'sharing',
  kind: 'write',
  input: { code: z.string().trim().min(4).max(200) },
  handler: async (args, ctx, { signal }) => {
    const res = await ctx.client.post<{ permission?: Permission; node?: { id: string; name: string } }>('/nodes/invitations/join', {
      json: { code: args.code },
      signal,
    });
    return ok(
      { node: res?.node ? { id: res.node.id, name: res.node.name } : null, permission: res?.permission ? formatPermission(res.permission) : null },
      'Invitation accepted.',
    );
  },
});

export const sharingTools = [findUser, listPermissions, shareNode, updatePermission, revokePermission, manageInvitations, joinInvitation];

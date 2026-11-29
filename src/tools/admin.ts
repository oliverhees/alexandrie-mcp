import { z } from 'zod';
import { USER_ROLE_ADMIN, type User } from '../alexandrie/types.js';
import { iso } from '../services/tree.js';
import { defineTool, ok } from './registry.js';

export const adminStats = defineTool({
  name: 'alexandrie_admin_stats',
  title: 'Instance statistics (admin)',
  description:
    'Instance-wide statistics: totals, growth over the last 12 months, top users by nodes/storage. Requires an administrator service account.',
  toolset: 'admin',
  kind: 'read',
  input: { kind: z.enum(['overview', 'users', 'nodes']).default('overview') },
  handler: async (args, ctx, { signal }) => {
    const stats = await ctx.client.get<Record<string, unknown>>(`/stats/${args.kind}`, { signal });
    return ok({ kind: args.kind, ...stats });
  },
});

export const adminListUsers = defineTool({
  name: 'alexandrie_admin_list_users',
  title: 'List all users (admin)',
  description: 'Lists all user accounts of the instance (id, username, name, role, 2FA). Requires an administrator service account.',
  toolset: 'admin',
  kind: 'read',
  input: {
    query: z.string().optional().describe('Filter by username, name or e-mail (case-insensitive)'),
    limit: z.number().int().min(1).max(1000).default(200),
    offset: z.number().int().min(0).default(0),
  },
  handler: async (args, ctx, { signal }) => {
    let users = (await ctx.client.get<User[] | null>('/users', { signal })) ?? [];
    if (args.query) {
      const q = args.query.toLowerCase();
      users = users.filter(u => [u.username, u.firstname, u.lastname, u.email].some(v => v?.toLowerCase().includes(q)));
    }
    const page = users.slice(args.offset, args.offset + args.limit);
    return ok({
      total: users.length,
      count: page.length,
      users: page.map(u => ({
        id: u.id,
        username: u.username,
        name: [u.firstname, u.lastname].filter(Boolean).join(' ') || null,
        email: u.email ?? null,
        is_admin: (u.role & USER_ROLE_ADMIN) === USER_ROLE_ADMIN,
        totp_enabled: u.totp_enabled,
        created_at: iso(u.created_timestamp),
      })),
    });
  },
});

export const adminTools = [adminStats, adminListUsers];

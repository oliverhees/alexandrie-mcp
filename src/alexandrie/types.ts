/**
 * Types mirroring the Alexandrie backend models (backend/models/*.go).
 * All IDs are 64-bit snowflakes serialized as decimal strings.
 */

export type Snowflake = string;

/** Node roles (frontend/app/stores/db_structures.d.ts). */
export const NodeRole = {
  Team: 0,
  Workspace: 1,
  Category: 2,
  Document: 3,
  Resource: 4,
} as const;
export type NodeRoleValue = (typeof NodeRole)[keyof typeof NodeRole];

export const ROLE_NAMES: Record<number, string> = {
  0: 'team',
  1: 'workspace',
  2: 'category',
  3: 'document',
  4: 'resource',
};
export const ROLE_BY_NAME = { team: 0, workspace: 1, category: 2, document: 3, resource: 4 } as const;
export type RoleName = keyof typeof ROLE_BY_NAME;

/** `accessibility` field. 3 = published (readable through the public link). */
export const ACCESSIBILITY_NAMES: Record<number, string> = { 1: 'private', 2: 'draft', 3: 'published' };
export const ACCESSIBILITY_BY_NAME = { private: 1, draft: 2, published: 3 } as const;
export type AccessibilityName = keyof typeof ACCESSIBILITY_BY_NAME;

/** `access` field = general access for published nodes. 0 viewer, 2 editor. */
export const PUBLIC_ACCESS_BY_NAME = { view: 0, edit: 2 } as const;
export type PublicAccessName = keyof typeof PUBLIC_ACCESS_BY_NAME;

/** Per-user node permission levels (backend/permissions/constants.go). */
export const PERMISSION_BY_NAME = { read: 1, write: 2, admin: 3 } as const;
export type PermissionName = keyof typeof PERMISSION_BY_NAME;
export const PERMISSION_NAMES: Record<number, string> = { 0: 'none', 1: 'read', 2: 'write', 3: 'admin', 4: 'owner' };

/** Global user roles (bit flags). */
export const USER_ROLE_ADMIN = 2;

/** `order` value used by the frontend to pin a node. */
export const ORDER_PINNED = -1;

export type JsonObject = Record<string, unknown>;

export interface AlexandrieNode {
  id: Snowflake;
  user_id: Snowflake;
  parent_id?: Snowflake | null;
  name: string;
  description?: string | null;
  tags?: string | null;
  role: number;
  color?: number | null;
  icon?: string | null;
  thumbnail?: string | null;
  theme?: string | null;
  accessibility?: number | null;
  access?: number;
  display?: number | null;
  order?: number | null;
  content?: string | null;
  content_compiled?: string | null;
  size?: number | null;
  metadata?: JsonObject | null;
  created_timestamp: number;
  updated_timestamp: number;
  permissions?: Permission[] | null;
}

export interface Permission {
  id: Snowflake;
  node_id: Snowflake;
  user_id: Snowflake;
  permission: number;
  created_timestamp: number;
}

export interface NodeInvitation {
  id: Snowflake;
  invitation_code: string;
  permission_level: number;
  node_id: Snowflake;
  created_timestamp: number;
}

export interface NodeWithPermissions {
  node: AlexandrieNode;
  permissions: Permission[] | null;
}

export interface NodeSearchResult {
  id: Snowflake;
  user_id: Snowflake;
  parent_id?: Snowflake | null;
  name: string;
  description?: string | null;
  tags?: string | null;
  role: number;
  accessibility?: number | null;
  icon?: string | null;
  relevance: number;
  content_snippet?: string | null;
  created_timestamp: number;
  updated_timestamp: number;
}

export interface User {
  id: Snowflake;
  username: string;
  firstname?: string | null;
  lastname?: string | null;
  role: number;
  type: number;
  avatar?: string | null;
  email?: string | null;
  totp_enabled: boolean;
  totp_forced?: boolean;
  created_timestamp: number;
  updated_timestamp: number;
}

export interface PublicUser {
  id: Snowflake;
  username: string;
  avatar?: string | null;
  created_timestamp: number;
  updated_timestamp: number;
}

export interface BackupJob {
  id: string;
  user_id: Snowflake;
  status: 'pending' | 'processing' | 'completed' | 'failed' | string;
  options: Record<string, boolean>;
  progress: number;
  message: string;
  download_url?: string;
  error?: string;
  created_at: string;
  updated_at: string;
  expires_at?: string;
}

export interface KanbanColumn {
  id: string;
  title: string;
  color: number;
  order: number;
}

export interface KanbanData {
  columns: KanbanColumn[];
  cardColumns: Record<string, string>;
  users: Record<string, string[]>;
}

/** Envelope used by every Alexandrie API response. */
export interface ApiEnvelope<T> {
  status: 'success' | 'error';
  timestamp: number;
  result?: T;
  message?: string;
}

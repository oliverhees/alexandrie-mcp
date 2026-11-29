import { adminTools } from './admin.js';
import { backupTools } from './backup.js';
import { discoveryTools } from './discovery.js';
import { editingTools } from './editing.js';
import { kanbanTools } from './kanban.js';
import type { AnyToolDefinition } from './registry.js';
import { resourceTools } from './resources.js';
import { sharingTools } from './sharing.js';

/** Every tool this server can offer. Which ones are exposed depends on the configuration. */
export const ALL_TOOLS: AnyToolDefinition[] = [
  ...discoveryTools,
  ...editingTools,
  ...kanbanTools,
  ...sharingTools,
  ...resourceTools,
  ...backupTools,
  ...adminTools,
];

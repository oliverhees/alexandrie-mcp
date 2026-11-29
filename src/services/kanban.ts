import { ToolInputError } from '../alexandrie/errors.js';
import type { AlexandrieNode, KanbanColumn, KanbanData } from '../alexandrie/types.js';

/**
 * Kanban boards live in the `metadata.kanban` of a container node (workspace,
 * category, …). Cards are the direct child documents of that container.
 * Mirrors frontend/app/components/Kanban/Board.vue.
 */
export const DEFAULT_COLUMNS: KanbanColumn[] = [
  { id: '0', title: 'Backlog', color: 1, order: 0 },
  { id: '1', title: 'To Do', color: 6, order: 1 },
  { id: '2', title: 'In Progress', color: 3, order: 2 },
  { id: '3', title: 'Done', color: 5, order: 3 },
];

export function readKanban(container: AlexandrieNode): KanbanData {
  const raw = (container.metadata as { kanban?: Partial<KanbanData> } | null | undefined)?.kanban;
  return {
    columns: Array.isArray(raw?.columns) && raw.columns.length ? raw.columns.map(c => ({ ...c })) : DEFAULT_COLUMNS.map(c => ({ ...c })),
    cardColumns: { ...(raw?.cardColumns ?? {}) },
    users: Object.fromEntries(Object.entries(raw?.users ?? {}).map(([k, v]) => [k, [...(v ?? [])]])),
  };
}

export function withKanban(container: AlexandrieNode, data: KanbanData): Record<string, unknown> {
  return { ...(container.metadata ?? {}), kanban: data };
}

export function sortedColumns(data: KanbanData): KanbanColumn[] {
  return [...data.columns].sort((a, b) => a.order - b.order);
}

/** Resolve a column by id or (case-insensitive) title. */
export function resolveColumn(data: KanbanData, ref: string): KanbanColumn {
  const byId = data.columns.find(c => c.id === ref);
  if (byId) return byId;
  const byTitle = data.columns.filter(c => c.title.trim().toLowerCase() === ref.trim().toLowerCase());
  if (byTitle.length === 1) return byTitle[0]!;
  const names = sortedColumns(data)
    .map(c => `"${c.title}" (id:${c.id})`)
    .join(', ');
  if (byTitle.length > 1) throw new ToolInputError(`column title "${ref}" is ambiguous; use the column id. Columns: ${names}`);
  throw new ToolInputError(`column "${ref}" not found. Columns: ${names}`);
}

/** Column id a card is shown in (unassigned cards appear in the first column). */
export function columnOfCard(data: KanbanData, cardId: string): string | undefined {
  const assigned = data.cardColumns[cardId];
  if (assigned && data.columns.some(c => c.id === assigned)) return assigned;
  return sortedColumns(data)[0]?.id;
}

export function nextColumnId(data: KanbanData): string {
  const numeric = data.columns.map(c => Number(c.id)).filter(n => Number.isInteger(n));
  return String(numeric.length ? Math.max(...numeric) + 1 : Date.now());
}

export interface BoardView {
  board_id: string;
  board_name: string;
  columns: {
    id: string;
    title: string;
    color: number;
    order: number;
    cards: { id: string; name: string; tags: string[]; assignees: string[]; updated_at: string }[];
  }[];
}

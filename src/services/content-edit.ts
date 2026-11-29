import { ToolInputError } from '../alexandrie/errors.js';
import { parseAtxHeading, trimChar, trimEndChar, trimStartChar } from '../util/strings.js';

/**
 * Pure, deterministic text edit operations for Markdown documents.
 * They let agents make surgical changes without re-sending (and possibly
 * corrupting) the whole document.
 */
export type ContentOperation =
  | { type: 'append'; text: string }
  | { type: 'prepend'; text: string }
  | { type: 'replace'; find: string; replace: string; expected_count?: number | undefined; replace_all?: boolean | undefined }
  | { type: 'insert_after_heading'; heading: string; text: string }
  | { type: 'replace_section'; heading: string; text: string }
  | { type: 'delete_section'; heading: string };

export interface EditResult {
  content: string;
  applied: string[];
}

interface Heading {
  line: number;
  level: number;
  title: string;
}

function findHeadings(lines: string[]): Heading[] {
  const out: Heading[] = [];
  let inFence: string | undefined;
  lines.forEach((line, i) => {
    const fence = line.match(/^\s*(```+|~~~+)/);
    if (fence) {
      const marker = fence[1]!;
      if (!inFence) inFence = marker[0]!;
      else if (marker[0] === inFence) inFence = undefined;
      return;
    }
    if (inFence) return;
    const h = parseAtxHeading(line);
    if (h) out.push({ line: i, level: h.level, title: h.title });
  });
  return out;
}

function normalizeHeading(h: string): string {
  const parsed = parseAtxHeading(h.trim());
  return (parsed ? parsed.title : h).trim().toLowerCase();
}

function locateSection(lines: string[], heading: string): { start: number; bodyStart: number; end: number } {
  const headings = findHeadings(lines);
  const wanted = normalizeHeading(heading);
  const matches = headings.filter(h => h.title.toLowerCase() === wanted);
  if (matches.length === 0) {
    const available = headings.map(h => `${'#'.repeat(h.level)} ${h.title}`).slice(0, 30);
    throw new ToolInputError(
      `heading "${heading}" not found.${available.length ? ` Available headings: ${available.join(' | ')}` : ' The document has no headings.'}`,
    );
  }
  if (matches.length > 1) throw new ToolInputError(`heading "${heading}" is ambiguous (${matches.length} matches); use a more specific operation`);
  const h = matches[0]!;
  const next = headings.find(o => o.line > h.line && o.level <= h.level);
  return { start: h.line, bodyStart: h.line + 1, end: next ? next.line : lines.length };
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let idx = haystack.indexOf(needle);
  while (idx !== -1) {
    count++;
    idx = haystack.indexOf(needle, idx + needle.length);
  }
  return count;
}

function joinBlock(a: string, b: string): string {
  if (!a) return b;
  if (!b) return a;
  return `${trimEndChar(a, '\n')}\n\n${trimStartChar(b, '\n')}`;
}

/** Apply all operations in order. Throws (and changes nothing) if any operation fails. */
export function applyContentOperations(original: string, ops: ContentOperation[]): EditResult {
  let content = original;
  const applied: string[] = [];
  for (const [i, op] of ops.entries()) {
    const label = `#${i + 1} ${op.type}`;
    switch (op.type) {
      case 'append':
        content = joinBlock(content, op.text);
        if (!content.endsWith('\n')) content += '\n';
        applied.push(label);
        break;
      case 'prepend':
        content = joinBlock(op.text, content);
        applied.push(label);
        break;
      case 'replace': {
        const n = countOccurrences(content, op.find);
        if (n === 0) throw new ToolInputError(`operation ${label}: text to find was not found (search is exact and case-sensitive)`);
        const expected = op.expected_count ?? (op.replace_all ? undefined : 1);
        if (expected !== undefined && n !== expected) {
          throw new ToolInputError(
            `operation ${label}: expected ${expected} occurrence(s) but found ${n}. Add more surrounding context to "find", or set replace_all=true.`,
          );
        }
        content = content.split(op.find).join(op.replace);
        applied.push(`${label} (${n}x)`);
        break;
      }
      case 'insert_after_heading': {
        const lines = content.split('\n');
        const sec = locateSection(lines, op.heading);
        lines.splice(sec.bodyStart, 0, '', ...trimEndChar(op.text, '\n').split('\n'));
        content = lines.join('\n');
        applied.push(label);
        break;
      }
      case 'replace_section': {
        const lines = content.split('\n');
        const sec = locateSection(lines, op.heading);
        const body = ['', ...trimChar(op.text, '\n').split('\n'), ''];
        lines.splice(sec.bodyStart, sec.end - sec.bodyStart, ...body);
        content = lines.join('\n');
        applied.push(label);
        break;
      }
      case 'delete_section': {
        const lines = content.split('\n');
        const sec = locateSection(lines, op.heading);
        lines.splice(sec.start, sec.end - sec.start);
        content = lines.join('\n');
        applied.push(label);
        break;
      }
    }
  }
  return { content, applied };
}

/** Return the list of headings (outline) of a Markdown document. */
export function outline(content: string): { level: number; title: string; line: number }[] {
  return findHeadings(content.split('\n')).map(h => ({ level: h.level, title: h.title, line: h.line + 1 }));
}

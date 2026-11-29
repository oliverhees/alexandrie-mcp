/**
 * Linear-time string helpers. Used instead of regular expressions such as
 * `/\n+$/` or `/\/+$/`, which can backtrack polynomially on attacker-controlled
 * input (ReDoS, CWE-1333).
 */

export function trimEndChar(s: string, ch: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === ch) end--;
  return s.slice(0, end);
}

export function trimStartChar(s: string, ch: string): string {
  let start = 0;
  while (start < s.length && s[start] === ch) start++;
  return s.slice(start);
}

export function trimChar(s: string, ch: string): string {
  return trimEndChar(trimStartChar(s, ch), ch);
}

const isBlank = (c: string | undefined) => c === ' ' || c === '\t';

/**
 * Parse an ATX Markdown heading ("## Title ##") in linear time.
 * Returns undefined for non-heading lines.
 */
export function parseAtxHeading(line: string): { level: number; title: string } | undefined {
  let level = 0;
  while (level < line.length && line[level] === '#') level++;
  if (level < 1 || level > 6) return undefined;
  if (!isBlank(line[level])) return undefined;
  let end = line.length;
  while (end > level && isBlank(line[end - 1])) end--;
  // optional closing sequence of '#' preceded by whitespace
  let closing = end;
  while (closing > level && line[closing - 1] === '#') closing--;
  if (closing < end && (closing === level || isBlank(line[closing - 1]))) end = closing;
  return { level, title: line.slice(level, end).trim() };
}

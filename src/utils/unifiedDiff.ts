/**
 * Single source of truth for unified diffs, shared by the client and the server.
 * Emits real hunks with configurable context so the output is applyable with
 * `git apply` / `patch`, unlike the previous single-hunk approximation.
 */

type OpType = ' ' | '-' | '+';

interface Op {
  type: OpType;
  line: string;
}

export type UnifiedDiffRowKind =
  | 'file'
  | 'hunk'
  | 'context'
  | 'added'
  | 'removed'
  | 'marker';

export interface UnifiedDiffRow {
  text: string;
  kind: UnifiedDiffRowKind;
  oldLineNumber: number | null;
  newLineNumber: number | null;
}

const MAX_LCS_CELLS = 4_000_000;
const DEFAULT_CONTEXT_LINES = 3;

function splitLines(text: string): { lines: string[]; endsWithNewline: boolean } {
  if (text === '') return { lines: [], endsWithNewline: false };
  const endsWithNewline = /\r?\n$/.test(text);
  const lines = text.split(/\r?\n/).map((line) => line.replace(/\r$/, ''));
  if (endsWithNewline) lines.pop();
  return { lines, endsWithNewline };
}

function normalizeFileName(fileName: string): string {
  return fileName.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

/**
 * Linear fallback for inputs too large for the LCS table: keep the common
 * prefix/suffix and collapse the middle into one replaced block.
 */
function fallbackOps(oldLines: string[], newLines: string[]): Op[] {
  let prefix = 0;
  while (
    prefix < oldLines.length &&
    prefix < newLines.length &&
    oldLines[prefix] === newLines[prefix]
  ) {
    prefix++;
  }
  let suffix = 0;
  while (
    suffix < oldLines.length - prefix &&
    suffix < newLines.length - prefix &&
    oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]
  ) {
    suffix++;
  }

  const ops: Op[] = [];
  for (let i = 0; i < prefix; i++) ops.push({ type: ' ', line: oldLines[i] });
  for (let i = prefix; i < oldLines.length - suffix; i++) {
    ops.push({ type: '-', line: oldLines[i] });
  }
  for (let i = prefix; i < newLines.length - suffix; i++) {
    ops.push({ type: '+', line: newLines[i] });
  }
  for (let i = oldLines.length - suffix; i < oldLines.length; i++) {
    ops.push({ type: ' ', line: oldLines[i] });
  }
  return ops;
}

function diffOps(oldLines: string[], newLines: string[]): Op[] {
  const m = oldLines.length;
  const n = newLines.length;
  if (m === 0) return newLines.map((line): Op => ({ type: '+', line }));
  if (n === 0) return oldLines.map((line): Op => ({ type: '-', line }));
  if (m * n > MAX_LCS_CELLS) return fallbackOps(oldLines, newLines);

  const width = n + 1;
  const dp = new Uint32Array((m + 1) * width);
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i * width + j] =
        oldLines[i] === newLines[j]
          ? dp[(i + 1) * width + (j + 1)] + 1
          : Math.max(dp[(i + 1) * width + j], dp[i * width + (j + 1)]);
    }
  }

  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      ops.push({ type: ' ', line: oldLines[i] });
      i++;
      j++;
    } else if (dp[(i + 1) * width + j] >= dp[i * width + (j + 1)]) {
      ops.push({ type: '-', line: oldLines[i] });
      i++;
    } else {
      ops.push({ type: '+', line: newLines[j] });
      j++;
    }
  }
  while (i < m) ops.push({ type: '-', line: oldLines[i++] });
  while (j < n) ops.push({ type: '+', line: newLines[j++] });
  return ops;
}

function buildHunks(
  ops: Op[],
  oldLines: string[],
  newLines: string[],
  oldEndsWithNewline: boolean,
  newEndsWithNewline: boolean,
  contextLines: number
): string[] {
  const changeIndices: number[] = [];
  ops.forEach((op, index) => {
    if (op.type !== ' ') changeIndices.push(index);
  });
  if (changeIndices.length === 0) return [];

  // oldBefore[i] / newBefore[i] = 1-based line number of ops[i] on each side.
  const oldBefore = new Array<number>(ops.length + 1);
  const newBefore = new Array<number>(ops.length + 1);
  oldBefore[0] = 1;
  newBefore[0] = 1;
  for (let i = 0; i < ops.length; i++) {
    oldBefore[i + 1] = oldBefore[i] + (ops[i].type === '+' ? 0 : 1);
    newBefore[i + 1] = newBefore[i] + (ops[i].type === '-' ? 0 : 1);
  }

  const groups: Array<{ first: number; last: number }> = [];
  let first = changeIndices[0];
  let last = changeIndices[0];
  for (let k = 1; k < changeIndices.length; k++) {
    const next = changeIndices[k];
    if (next - last - 1 <= contextLines * 2) {
      last = next;
    } else {
      groups.push({ first, last });
      first = next;
      last = next;
    }
  }
  groups.push({ first, last });

  const output: string[] = [];
  for (const group of groups) {
    const start = Math.max(0, group.first - contextLines);
    const end = Math.min(ops.length - 1, group.last + contextLines);

    let oldStart = oldBefore[start];
    let oldLength = 0;
    let newStart = newBefore[start];
    let newLength = 0;
    for (let i = start; i <= end; i++) {
      if (ops[i].type !== '+') oldLength++;
      if (ops[i].type !== '-') newLength++;
    }
    if (oldLength === 0) oldStart = Math.max(0, oldStart - 1);
    if (newLength === 0) newStart = Math.max(0, newStart - 1);

    output.push(`@@ -${oldStart},${oldLength} +${newStart},${newLength} @@`);

    for (let i = start; i <= end; i++) {
      const op = ops[i];
      output.push(`${op.type}${op.line}`);

      const oldIndex = oldBefore[i] - 1;
      const newIndex = newBefore[i] - 1;
      const touchesOldLastLine = op.type !== '+' && oldIndex === oldLines.length - 1;
      const touchesNewLastLine = op.type !== '-' && newIndex === newLines.length - 1;
      if (touchesOldLastLine && !oldEndsWithNewline) {
        output.push('\\ No newline at end of file');
      } else if (touchesNewLastLine && !newEndsWithNewline) {
        output.push('\\ No newline at end of file');
      }
    }
  }
  return output;
}

export function computeUnifiedDiff(
  fileName: string,
  original: string,
  patched: string,
  options: { contextLines?: number } = {}
): string {
  const contextLines = options.contextLines ?? DEFAULT_CONTEXT_LINES;
  const old = splitLines(original);
  const next = splitLines(patched);
  const name = normalizeFileName(fileName);
  const header = `--- a/${name}\n+++ b/${name}`;
  if (original === patched) return `${header}\n`;

  const ops = diffOps(old.lines, next.lines);
  const body = buildHunks(
    ops,
    old.lines,
    next.lines,
    old.endsWithNewline,
    next.endsWithNewline,
    contextLines
  );
  // A patch file must end with a newline or `git apply` reports a corrupt patch.
  return body.length > 0 ? `${header}\n${body.join('\n')}\n` : `${header}\n`;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

/** Rows for rendering a diff with real old/new line numbers in the gutters. */
export function annotateUnifiedDiff(diff: string): UnifiedDiffRow[] {
  let oldNo = 0;
  let newNo = 0;
  const lines = diff.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  return lines.map((text): UnifiedDiffRow => {
    if (text.startsWith('--- ') || text.startsWith('+++ ')) {
      return { text, kind: 'file', oldLineNumber: null, newLineNumber: null };
    }
    const header = text.match(HUNK_HEADER);
    if (header) {
      oldNo = Number(header[1]);
      newNo = Number(header[2]);
      return { text, kind: 'hunk', oldLineNumber: null, newLineNumber: null };
    }
    if (text.startsWith('\\')) {
      return { text, kind: 'marker', oldLineNumber: null, newLineNumber: null };
    }
    if (text.startsWith('+')) {
      const row: UnifiedDiffRow = {
        text,
        kind: 'added',
        oldLineNumber: null,
        newLineNumber: newNo,
      };
      newNo++;
      return row;
    }
    if (text.startsWith('-')) {
      const row: UnifiedDiffRow = {
        text,
        kind: 'removed',
        oldLineNumber: oldNo,
        newLineNumber: null,
      };
      oldNo++;
      return row;
    }
    const row: UnifiedDiffRow = {
      text,
      kind: 'context',
      oldLineNumber: oldNo,
      newLineNumber: newNo,
    };
    oldNo++;
    newNo++;
    return row;
  });
}

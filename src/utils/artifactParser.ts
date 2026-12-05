import type {
  ArtifactCategory,
  ArtifactFile,
  MetricSeriesPoint,
  ParsedArtifactSummary,
  ParsedLogLine,
} from '../types/incident';

// One diff implementation for the whole app; see utils/unifiedDiff.ts.
export { computeUnifiedDiff, annotateUnifiedDiff } from './unifiedDiff';

export function detectArtifactCategory(
  fileName: string,
  content: string
): ArtifactCategory {
  const lower = fileName.toLowerCase();
  if (
    lower.endsWith('.log') ||
    lower.includes('stacktrace') ||
    lower.includes('error') ||
    lower.includes('stderr')
  ) {
    return 'logs';
  }
  if (
    lower.endsWith('.csv') ||
    lower.includes('metric') ||
    lower.includes('telemetry') ||
    lower.includes('latency')
  ) {
    return 'metrics';
  }
  if (
    lower.endsWith('.ts') ||
    lower.endsWith('.tsx') ||
    lower.endsWith('.js') ||
    lower.endsWith('.mjs') ||
    lower.endsWith('.cjs') ||
    lower.endsWith('.py') ||
    lower.endsWith('.go') ||
    lower.endsWith('.java') ||
    lower.endsWith('.diff') ||
    lower.endsWith('.patch')
  ) {
    return 'code';
  }
  if (
    lower.endsWith('.md') ||
    lower.includes('postmortem') ||
    lower.includes('runbook') ||
    lower.includes('incident')
  ) {
    return 'runbook';
  }

  // Heuristic inspection on content for .txt or .json
  if (lower.endsWith('.json')) {
    try {
      const parsed = JSON.parse(content);
      if (Array.isArray(parsed) && parsed.length > 0 && typeof parsed[0] === 'object') {
        const keys = Object.keys(parsed[0] as Record<string, unknown>);
        const hasNumeric = keys.some(
          (k) => typeof (parsed[0] as Record<string, unknown>)[k] === 'number'
        );
        if (hasNumeric) return 'metrics';
      }
    } catch {
      // fall through
    }
  }

  if (/\b(ERROR|WARN|FATAL|Exception|Traceback|at\s+\S+\s+\()/m.test(content)) {
    return 'logs';
  }
  if (/\b(export\s+(async\s+)?function|const\s+\w+\s*=|import\s+.*from)\b/.test(content)) {
    return 'code';
  }
  return 'runbook';
}

export function parseLogLines(content: string): ParsedLogLine[] {
  const lines = content.split(/\r?\n/);
  return lines
    .map((raw, idx): ParsedLogLine | null => {
      if (!raw.trim()) return null;
      const tsMatch = raw.match(
        /^(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?|\d{2}:\d{2}:\d{2}(?:\.\d+)?)/
      );
      const levelMatch = raw.match(/\b(ERROR|FATAL|CRITICAL|WARN|WARNING|INFO|DEBUG)\b/i);
      let level: ParsedLogLine['level'] = 'INFO';
      if (levelMatch) {
        const token = levelMatch[1].toUpperCase();
        if (token === 'ERROR' || token === 'FATAL' || token === 'CRITICAL') {
          level = 'ERROR';
        } else if (token === 'WARN' || token === 'WARNING') {
          level = 'WARN';
        } else if (token === 'DEBUG') {
          level = 'DEBUG';
        }
      } else if (/Error:|Exception|Unhandled|timeout|exhausted/i.test(raw)) {
        level = 'ERROR';
      }

      return {
        lineNumber: idx + 1,
        timestamp: tsMatch ? tsMatch[1] : `L${idx + 1}`,
        level,
        message: raw,
        raw,
      };
    })
    .filter((item): item is ParsedLogLine => item !== null);
}

export function parseMetricsContent(content: string): {
  metricKeys: string[];
  metricPoints: MetricSeriesPoint[];
} {
  const trimmed = content.trim();
  if (!trimmed) return { metricKeys: [], metricPoints: [] };

  // Try JSON array first
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const raw = JSON.parse(trimmed) as unknown;
      const arr: unknown[] = Array.isArray(raw)
        ? raw
        : raw &&
            typeof raw === 'object' &&
            Array.isArray((raw as { series?: unknown[] }).series)
          ? (raw as { series: unknown[] }).series
          : [];
      if (arr.length > 0 && typeof arr[0] === 'object' && arr[0] !== null) {
        const sample = arr[0] as Record<string, unknown>;
        const labelKey =
          Object.keys(sample).find((k) => typeof sample[k] === 'string') || 'index';
        const metricKeys = Object.keys(sample).filter(
          (k) => typeof sample[k] === 'number'
        );
        const metricPoints: MetricSeriesPoint[] = arr.map(
          (row: unknown, idx: number) => {
            const rec = (row && typeof row === 'object' ? row : {}) as Record<
              string,
              unknown
            >;
          const values: Record<string, number> = {};
          for (const key of metricKeys) {
            const num = Number(rec[key]);
            if (Number.isFinite(num)) values[key] = num;
          }
          return {
            label:
              labelKey !== 'index' && rec[labelKey] != null
                ? String(rec[labelKey])
                : `#${idx + 1}`,
            values,
          };
        });
        return { metricKeys, metricPoints };
      }
    } catch {
      // Fallback to CSV parser
    }
  }

  // Parse CSV / TSV
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return { metricKeys: [], metricPoints: [] };

  const delimiter = lines[0].includes('\t') ? '\t' : ',';
  const headers = lines[0].split(delimiter).map((h) => h.trim().replace(/^"|"$/g, ''));
  const firstData = lines[1].split(delimiter).map((c) => c.trim().replace(/^"|"$/g, ''));

  const metricIndices: number[] = [];
  let labelIdx = 0;

  headers.forEach((_, idx) => {
    const val = Number(firstData[idx]);
    if (firstData[idx] !== '' && Number.isFinite(val)) {
      metricIndices.push(idx);
    } else if (idx === 0) {
      labelIdx = 0;
    }
  });

  if (metricIndices.length === 0) return { metricKeys: [], metricPoints: [] };
  if (metricIndices.includes(labelIdx) && headers.length > 1) {
    const nonNumericIdx = headers.findIndex((_, i) => !metricIndices.includes(i));
    if (nonNumericIdx >= 0) labelIdx = nonNumericIdx;
  }

  const metricKeys = metricIndices.map((idx) => headers[idx] || `series_${idx}`);
  const metricPoints: MetricSeriesPoint[] = [];

  for (let r = 1; r < lines.length; r++) {
    const cols = lines[r].split(delimiter).map((c) => c.trim().replace(/^"|"$/g, ''));
    const values: Record<string, number> = {};
    metricIndices.forEach((colIdx, mIdx) => {
      const num = Number(cols[colIdx]);
      if (Number.isFinite(num)) {
        values[metricKeys[mIdx]] = num;
      }
    });
    metricPoints.push({
      label: cols[labelIdx] || `#${r}`,
      values,
    });
  }

  return { metricKeys, metricPoints };
}

export function summarizeArtifact(
  fileName: string,
  category: ArtifactCategory,
  content: string
): ParsedArtifactSummary {
  const lineCount = content ? content.split(/\r?\n/).length : 0;
  const summary: ParsedArtifactSummary = { lineCount };

  if (category === 'logs') {
    const parsed = parseLogLines(content);
    summary.errorCount = parsed.filter((l) => l.level === 'ERROR').length;
    summary.warnCount = parsed.filter((l) => l.level === 'WARN').length;
  } else if (category === 'metrics') {
    const { metricKeys, metricPoints } = parseMetricsContent(content);
    summary.metricKeys = metricKeys;
    summary.metricPoints = metricPoints;
  } else if (category === 'code') {
    const ext = fileName.split('.').pop()?.toLowerCase() || 'text';
    summary.language = ext;
  }

  return summary;
}

export function buildArtifactFile(
  fileName: string,
  content: string,
  explicitCategory?: ArtifactCategory,
  sizeBytes?: number
): ArtifactFile {
  const category = explicitCategory ?? detectArtifactCategory(fileName, content);
  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    name: fileName,
    category,
    sizeBytes: sizeBytes ?? new Blob([content]).size,
    content,
    summary: summarizeArtifact(fileName, category, content),
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

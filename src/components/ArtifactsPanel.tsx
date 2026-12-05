import { useMemo, useRef, useState } from 'react';
import type { ChangeEvent, DragEvent } from 'react';
import {
  Activity,
  BookOpen,
  Code2,
  FilePlus2,
  FileText,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import type {
  ArtifactCategory,
  ArtifactFile,
} from '../types/incident';
import {
  buildArtifactFile,
  formatBytes,
  parseLogLines,
} from '../utils/artifactParser';
import { MetricsChart } from './MetricsChart';

interface ArtifactsPanelProps {
  artifacts: ArtifactFile[];
  selectedArtifactId: string | null;
  highlightedLine: number | null;
  onSelectArtifact: (id: string) => void;
  onAddArtifacts: (files: ArtifactFile[]) => void;
  onRemoveArtifact: (id: string) => void;
  /** A manager reviewing another employee's incident cannot change artifacts. */
  readOnly?: boolean;
}

// Keep the browser responsive: hard caps plus a visible notice for skipped files.
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_ARTIFACTS = 25;

const BUCKETS: Array<{
  category: ArtifactCategory;
  title: string;
  acceptHint: string;
  Icon: typeof FileText;
}> = [
  {
    category: 'logs',
    title: 'Logs & Stack Traces',
    acceptHint: '.log, .txt, stderr',
    Icon: FileText,
  },
  {
    category: 'metrics',
    title: 'Metrics & Telemetry',
    acceptHint: '.csv, .json',
    Icon: Activity,
  },
  {
    category: 'code',
    title: 'Source Code & Diffs',
    acceptHint: '.ts, .js, .py, .go, .java, .diff',
    Icon: Code2,
  },
  {
    category: 'runbook',
    title: 'Past Incidents & Runbooks',
    acceptHint: '.md, .txt',
    Icon: BookOpen,
  },
];

export function ArtifactsPanel({
  artifacts,
  selectedArtifactId,
  highlightedLine,
  onSelectArtifact,
  onAddArtifacts,
  onRemoveArtifact,
  readOnly = false,
}: ArtifactsPanelProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [logFilter, setLogFilter] = useState<'ALL' | 'ERROR' | 'WARN'>('ALL');
  const [logSearch, setLogSearch] = useState('');
  const [showPasteModal, setShowPasteModal] = useState(false);
  const [pasteName, setPasteName] = useState('service-error.log');
  const [pasteCategory, setPasteCategory] = useState<ArtifactCategory>('logs');
  const [pasteContent, setPasteContent] = useState('');
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);

  const fileInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const universalInputRef = useRef<HTMLInputElement | null>(null);

  const selectedArtifact =
    artifacts.find((a) => a.id === selectedArtifactId) || artifacts[0] || null;

  const metricsArtifacts = useMemo(
    () =>
      artifacts.filter(
        (a) =>
          a.category === 'metrics' &&
          (a.summary.metricPoints?.length ?? 0) > 0 &&
          (a.summary.metricKeys?.length ?? 0) > 0
      ),
    [artifacts]
  );

  const parsedLogs = useMemo(() => {
    if (!selectedArtifact || selectedArtifact.category !== 'logs') return [];
    return parseLogLines(selectedArtifact.content);
  }, [selectedArtifact]);

  const filteredLogs = useMemo(() => {
    return parsedLogs.filter((line) => {
      if (logFilter === 'ERROR' && line.level !== 'ERROR') return false;
      if (logFilter === 'WARN' && line.level !== 'WARN' && line.level !== 'ERROR') {
        return false;
      }
      if (
        logSearch.trim() &&
        !line.raw.toLowerCase().includes(logSearch.trim().toLowerCase())
      ) {
        return false;
      }
      return true;
    });
  }, [parsedLogs, logFilter, logSearch]);

  async function ingestFileList(
    fileList: FileList | null,
    explicitCategory?: ArtifactCategory
  ) {
    if (!fileList || fileList.length === 0) return;
    const room = MAX_ARTIFACTS - artifacts.length;
    if (room <= 0) {
      setUploadNotice(
        `Artifact limit reached (${MAX_ARTIFACTS}). Remove a file to upload more.`
      );
      return;
    }

    const loaded: ArtifactFile[] = [];
    const skipped: string[] = [];
    for (const file of Array.from(fileList)) {
      if (loaded.length >= room) {
        skipped.push(`${file.name} (over the ${MAX_ARTIFACTS}-file limit)`);
        continue;
      }
      if (file.size > MAX_FILE_BYTES) {
        skipped.push(`${file.name} (over 1 MB)`);
        continue;
      }
      const content = await file.text();
      loaded.push(buildArtifactFile(file.name, content, explicitCategory, file.size));
    }

    setUploadNotice(
      skipped.length > 0
        ? `Skipped ${skipped.length} file(s): ${skipped.join(', ')}`
        : null
    );
    if (loaded.length > 0) onAddArtifacts(loaded);
  }

  function handleBucketInput(
    e: ChangeEvent<HTMLInputElement>,
    category: ArtifactCategory
  ) {
    void ingestFileList(e.target.files, category);
    e.target.value = '';
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragging(false);
    void ingestFileList(e.dataTransfer.files);
  }

  function handleSavePasted() {
    if (!pasteContent.trim()) return;
    const pasteBytes = new Blob([pasteContent]).size;
    if (pasteBytes > MAX_FILE_BYTES) {
      setUploadNotice(
        `Pasted content is ${formatBytes(pasteBytes)} — the limit is 1 MB. Trim it first.`
      );
      return;
    }
    if (artifacts.length >= MAX_ARTIFACTS) {
      setUploadNotice(
        `Artifact limit reached (${MAX_ARTIFACTS}). Remove a file to add more.`
      );
      return;
    }
    setUploadNotice(null);
    const file = buildArtifactFile(
      pasteName.trim() || 'artifact.txt',
      pasteContent,
      pasteCategory
    );
    onAddArtifacts([file]);
    setPasteContent('');
    setShowPasteModal(false);
  }

  return (
    <div className="space-y-6">
      {/* Multi-bucket real file uploader + drag-drop zone */}
      {!readOnly && (
      <section
        onDragOver={(e) => {
          e.preventDefault();
          setIsDragging(true);
        }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={handleDrop}
        className={`bg-white border rounded-lg p-5 transition-colors ${
          isDragging ? 'border-blue-600 bg-blue-50/40' : 'border-slate-200'
        }`}
      >
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Incident Evidence Upload
            </h2>
            <p className="text-xs text-slate-500">
              Drop files anywhere here or upload by evidence type. All files are parsed locally and sent to the investigation pipeline.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowPasteModal((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap cursor-pointer"
            >
              <FilePlus2 className="w-3.5 h-3.5" aria-hidden="true" />
              Paste Snippet
            </button>
            <button
              type="button"
              onClick={() => universalInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-md transition-colors whitespace-nowrap cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              Upload Files
            </button>
            <input
              ref={universalInputRef}
              type="file"
              multiple
              accept=".log,.txt,.json,.csv,.ts,.tsx,.js,.mjs,.py,.go,.java,.md,.diff,.patch,.yaml,.yml"
              onChange={(e) => {
                void ingestFileList(e.target.files);
                e.target.value = '';
              }}
              className="hidden"
            />
          </div>
        </div>

        {uploadNotice && (
          <div
            role="status"
            className="mb-3 px-3 py-2 bg-amber-50 border border-amber-200 rounded-md text-xs text-amber-900 flex items-start justify-between gap-2"
          >
            <span>{uploadNotice}</span>
            <button
              type="button"
              onClick={() => setUploadNotice(null)}
              aria-label="Dismiss upload notice"
              className="text-amber-700 hover:text-amber-900 cursor-pointer shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
          {BUCKETS.map(({ category, title, acceptHint, Icon }) => {
            const count = artifacts.filter((a) => a.category === category).length;
            return (
              <div
                key={category}
                className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70 flex flex-col justify-between gap-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-slate-900 truncate">
                      {title}
                    </p>
                    <p className="text-xs text-slate-500 font-mono mt-0.5">
                      {acceptHint}
                    </p>
                  </div>
                  <Icon className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
                </div>

                <div className="flex items-center justify-between text-xs pt-2 border-t border-slate-200/80">
                  <span className="text-slate-600 tabular-nums">
                    {count} {count === 1 ? 'file' : 'files'}
                  </span>
                  <button
                    type="button"
                    onClick={() => fileInputRefs.current[category]?.click()}
                    className="font-medium text-blue-700 hover:text-blue-800 cursor-pointer whitespace-nowrap"
                  >
                    + Add
                  </button>
                  <input
                    ref={(el) => {
                      fileInputRefs.current[category] = el;
                    }}
                    type="file"
                    multiple
                    onChange={(e) => handleBucketInput(e, category)}
                    className="hidden"
                  />
                </div>
              </div>
            );
          })}
        </div>

        {showPasteModal && (
          <div className="mt-4 pt-4 border-t border-slate-200 space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Filename
                </label>
                <input
                  type="text"
                  value={pasteName}
                  onChange={(e) => setPasteName(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white focus:outline-none focus:border-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Artifact Category
                </label>
                <select
                  value={pasteCategory}
                  onChange={(e) => setPasteCategory(e.target.value as ArtifactCategory)}
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white focus:outline-none focus:border-blue-600"
                >
                  <option value="logs">Logs & Traces</option>
                  <option value="metrics">Metrics CSV / JSON</option>
                  <option value="code">Source Code / Diff</option>
                  <option value="runbook">Past Incident / Runbook</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Content
              </label>
              <textarea
                rows={6}
                value={pasteContent}
                onChange={(e) => setPasteContent(e.target.value)}
                placeholder="Paste raw logs, stack trace, CSV metrics, or source code..."
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-md bg-white focus:outline-none focus:border-blue-600"
              />
            </div>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowPasteModal(false)}
                className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSavePasted}
                disabled={!pasteContent.trim()}
                className="px-3 py-1.5 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 rounded-md cursor-pointer"
              >
                Add Artifact
              </button>
            </div>
          </div>
        )}
      </section>
      )}

      {/* Metrics Chart rendered directly from uploaded CSV/JSON metrics */}
      {metricsArtifacts.map((m) => (
        <MetricsChart
          key={m.id}
          fileName={m.name}
          metricKeys={m.summary.metricKeys || []}
          points={m.summary.metricPoints || []}
        />
      ))}

      {/* Empty State when incident has no uploaded files */}
      {artifacts.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-lg p-10 text-center">
          <p className="text-sm font-semibold text-slate-900 mb-1">
            No incident artifacts uploaded yet
          </p>
          <p className="text-xs text-slate-500 max-w-md mx-auto mb-4">
            Upload your application logs, metrics CSV/JSON, source code files, or past incident postmortems above to begin an autonomous root-cause investigation.
          </p>
          <button
            type="button"
            onClick={() => universalInputRef.current?.click()}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            Select Files from Computer
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Artifact Inventory Table */}
          <div className="xl:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">
                Uploaded Artifacts ({artifacts.length})
              </h3>
              <span className="text-xs text-slate-500 tabular-nums">
                Click row to inspect
              </span>
            </div>

            <div className="divide-y divide-slate-100">
              {artifacts.map((art) => {
                const isSelected = selectedArtifact?.id === art.id;
                return (
                  <div
                    key={art.id}
                    onClick={() => onSelectArtifact(art.id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectArtifact(art.id);
                      }
                    }}
                    className={`px-4 py-2.5 flex items-center justify-between gap-3 text-xs cursor-pointer transition-colors ${
                      isSelected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="font-mono font-medium text-slate-900 truncate">
                        {art.name}
                      </p>
                      <p className="text-slate-500 tabular-nums mt-0.5">
                        <span className="capitalize">{art.category}</span>
                        <span aria-hidden="true"> · </span>
                        <span>{art.summary.lineCount} lines</span>
                        <span aria-hidden="true"> · </span>
                        <span>{formatBytes(art.sizeBytes)}</span>
                        {(art.summary.errorCount ?? 0) > 0 && (
                          <>
                            <span aria-hidden="true"> · </span>
                            <span className="text-red-700 font-medium">
                              {art.summary.errorCount} errors
                            </span>
                          </>
                        )}
                      </p>
                    </div>
                    {!readOnly && (
                      <button
                        type="button"
                        aria-label={`Remove ${art.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onRemoveArtifact(art.id);
                        }}
                        className="p-1.5 text-slate-400 hover:text-red-600 rounded transition-colors cursor-pointer shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Selected Artifact Inspector */}
          {selectedArtifact && (
            <div className="xl:col-span-7 bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-sm font-mono font-semibold text-slate-900 truncate">
                    {selectedArtifact.name}
                  </h3>
                  <p className="text-xs text-slate-500 tabular-nums">
                    {selectedArtifact.category} · {selectedArtifact.summary.lineCount}{' '}
                    lines · {formatBytes(selectedArtifact.sizeBytes)}
                  </p>
                </div>

                {selectedArtifact.category === 'logs' && (
                  <div className="flex items-center gap-2">
                    <div className="relative">
                      <Search
                        className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2"
                        aria-hidden="true"
                      />
                      <input
                        type="text"
                        value={logSearch}
                        onChange={(e) => setLogSearch(e.target.value)}
                        placeholder="Filter logs..."
                        className="pl-8 pr-2.5 py-1 text-xs border border-slate-200 rounded-md bg-slate-50 focus:bg-white focus:outline-none focus:border-blue-600 w-36"
                      />
                    </div>
                    <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 rounded-md">
                      {(['ALL', 'ERROR', 'WARN'] as const).map((lvl) => (
                        <button
                          key={lvl}
                          type="button"
                          onClick={() => setLogFilter(lvl)}
                          className={`px-2 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                            logFilter === lvl
                              ? 'bg-white text-slate-900 shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {lvl === 'ALL' ? 'All' : lvl === 'ERROR' ? 'Errors' : 'Warn+'}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div
                aria-label={`Log lines for ${selectedArtifact.name}`}
                className="bg-slate-900 text-slate-100 max-h-[420px] overflow-auto pane-scroll p-3 font-mono text-xs leading-relaxed"
              >
                {selectedArtifact.category === 'logs' ? (
                  filteredLogs.length === 0 ? (
                    <p className="text-slate-400 py-6 text-center">
                      No log lines match the active filter.
                    </p>
                  ) : (
                    filteredLogs.map((line) => {
                      const isHighlighted = highlightedLine === line.lineNumber;
                      const rowColor =
                        line.level === 'ERROR'
                          ? 'text-red-300 bg-red-950/35'
                          : line.level === 'WARN'
                            ? 'text-amber-300 bg-amber-950/20'
                            : 'text-slate-200';
                      return (
                        <div
                          key={line.lineNumber}
                          className={`flex gap-3 px-2 py-0.5 rounded-xs [content-visibility:auto] [contain-intrinsic-size:auto_18px] ${rowColor} ${
                            isHighlighted ? 'ring-1 ring-blue-400 bg-blue-950/50' : ''
                          }`}
                        >
                          <span className="text-slate-500 select-none w-8 text-right shrink-0 tabular-nums">
                            {line.lineNumber}
                          </span>
                          <span className="whitespace-pre-wrap break-all">
                            {line.raw}
                          </span>
                        </div>
                      );
                    })
                  )
                ) : (
                  selectedArtifact.content.split(/\r?\n/).map((line, idx) => {
                    const lineNum = idx + 1;
                    const isHighlighted = highlightedLine === lineNum;
                    return (
                      <div
                        key={lineNum}
                        className={`flex gap-3 px-2 py-0.5 rounded-xs ${
                          isHighlighted ? 'ring-1 ring-blue-400 bg-blue-950/50' : ''
                        }`}
                      >
                        <span className="text-slate-500 select-none w-8 text-right shrink-0 tabular-nums">
                          {lineNum}
                        </span>
                        <span className="whitespace-pre-wrap break-words">
                          {line || ' '}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

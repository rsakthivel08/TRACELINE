import { useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  Download,
  FlaskConical,
  History,
  Hourglass,
  Loader2,
  Play,
  RotateCcw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import type { UserRole } from '../types/auth';
import type {
  IncidentStatus,
  PatchFile,
  RootCauseAnalysis,
  SandboxExecutionSide,
  VerificationResult,
} from '../types/incident';
import {
  getAnalysisFiles,
  getAnalysisLanguage,
  getCombinedDiff,
  getLiveFiles,
  hasPatchChanges,
  languageLabel,
} from '../utils/patchFiles';
import { annotateUnifiedDiff } from '../utils/unifiedDiff';
import { PullRequestPanel } from './PullRequestPanel';

interface PatchVerificationPanelProps {
  incidentId: string;
  incidentTitle: string;
  status: IncidentStatus;
  approvedAt?: string;
  analysis?: RootCauseAnalysis;
  verification?: VerificationResult;
  verificationHistory: VerificationResult[];
  rolledBackAt?: string;
  isAnalyzing: boolean;
  isVerifying: boolean;
  hasArtifacts: boolean;
  onRunInvestigation: () => void;
  onUpdatePatch: (
    files: PatchFile[],
    reproTestCode: string,
    regressionTestCode: string
  ) => void;
  onRunVerification: () => void;
  onRequestApproval: () => void;
  onApprove: () => void;
  onRollbackPatch: () => void;
  role: UserRole;
  /** False when a manager is reviewing another employee's incident. */
  canEdit: boolean;
  isApprovalBusy: boolean;
}

function sideLabel(status: SandboxExecutionSide['status']): string {
  if (status === 'passed') return 'PASSED';
  if (status === 'failed') return 'FAILED';
  return 'ERRORED';
}

function formatRanAt(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function PatchVerificationPanel({
  incidentId,
  incidentTitle,
  status,
  approvedAt,
  analysis,
  verification,
  verificationHistory,
  rolledBackAt,
  isAnalyzing,
  isVerifying,
  hasArtifacts,
  onRunInvestigation,
  onUpdatePatch,
  onRunVerification,
  onRequestApproval,
  onApprove,
  onRollbackPatch,
  role,
  canEdit,
  isApprovalBusy,
}: PatchVerificationPanelProps) {
  const [viewMode, setViewMode] = useState<'diff' | 'edit'>('diff');
  const [copied, setCopied] = useState(false);
  const [activeFileIndex, setActiveFileIndex] = useState(0);

  // Hooks must run before the early returns below.
  const files = useMemo(() => (analysis ? getLiveFiles(analysis) : []), [analysis]);
  const language = useMemo(
    () => (analysis ? getAnalysisLanguage(analysis) : 'typescript'),
    [analysis]
  );
  const combinedDiff = useMemo(() => getCombinedDiff(files), [files]);
  const diffRows = useMemo(() => annotateUnifiedDiff(combinedDiff), [combinedDiff]);

  const activeIndex = Math.min(activeFileIndex, Math.max(files.length - 1, 0));
  const activeFile = files[activeIndex];
  const canRollback = Boolean(analysis && hasPatchChanges(files));
  const noSourceWarning = files.some(
    (file) => file.sourceArtifact?.matchedBy === 'none'
  );

  const beforeStatus = verification?.before.status;
  const beforeBadge =
    beforeStatus === 'failed'
      ? { label: 'REPRODUCED FAIL', toneClass: 'text-red-700' }
      : beforeStatus === 'passed'
        ? { label: 'UNEXPECTED PASS', toneClass: 'text-amber-700' }
        : { label: 'COULD NOT RUN', toneClass: 'text-amber-700' };

  const isManager = role === 'manager';
  const isVerified = verification?.verified === true;
  const canApprove = isManager && isVerified && status === 'approval_requested';
  const canRequestApproval =
    !isManager && canEdit && isVerified && status === 'verified';

  if (isAnalyzing) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4" aria-busy="true">
        <div className="h-5 w-52 bg-slate-200 rounded animate-pulse" />
        <div className="h-64 w-full bg-slate-900/10 rounded animate-pulse" />
      </div>
    );
  }

  if (!analysis) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-10 text-center">
        <p className="text-base font-semibold text-slate-900 mb-1">
          No proposed patch generated yet
        </p>
        <p className="text-xs text-slate-500 max-w-md mx-auto mb-5">
          {hasArtifacts
            ? 'Run the investigation first so Traceline can generate a concrete multi-file patch and an executable reproduction test.'
            : 'Upload incident files first to generate a root-cause patch and verification suite.'}
        </p>
        <button
          type="button"
          disabled={!hasArtifacts}
          onClick={onRunInvestigation}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 rounded-md cursor-pointer disabled:cursor-not-allowed"
        >
          <Play className="w-3.5 h-3.5" aria-hidden="true" />
          Run Investigation
        </button>
      </div>
    );
  }

  async function handleCopyDiff() {
    await navigator.clipboard.writeText(combinedDiff);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  }

  function handleDownloadDiff() {
    const blob = new Blob([combinedDiff], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${incidentId.toLowerCase()}-patch.diff`;
    a.click();
    URL.revokeObjectURL(url);
  }

  function updateActiveFile(patchedCode: string) {
    if (!analysis) return;
    const nextFiles = files.map((file, index) =>
      index === activeIndex ? { ...file, patchedCode } : file
    );
    onUpdatePatch(
      nextFiles,
      analysis.reproductionTestCode,
      analysis.regressionTestCode ?? ''
    );
  }

  function updateReproTest(reproductionTestCode: string) {
    if (!analysis) return;
    onUpdatePatch(
      files,
      reproductionTestCode,
      analysis.regressionTestCode ?? ''
    );
  }

  function updateRegressionTest(regressionTestCode: string) {
    if (!analysis) return;
    onUpdatePatch(files, analysis.reproductionTestCode, regressionTestCode);
  }

  return (
    <div className="space-y-6">
      {/* Patch Header & Controls */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-sm font-semibold text-slate-900">
              Proposed Patch ·{' '}
              <span className="font-mono">
                {files.length === 1
                  ? analysis.targetFile
                  : `${files.length} files`}
              </span>
              <span className="ml-2 inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                {languageLabel(language)}
              </span>
            </h2>
            <p className="text-xs text-slate-500">
              Inspect the unified diff, or adjust the patched files and the tests before
              executing the sandbox. Every file is sent to the same verification run.
            </p>
            {noSourceWarning && (
              <p className="text-xs text-amber-700 mt-1">
                At least one proposed file has no uploaded code artifact match — that
                file was authored by the model and may not match your repository.
              </p>
            )}
            {rolledBackAt && (
              <p className="text-xs text-amber-700 mt-1">
                Patch rolled back to the original code at{' '}
                {new Date(rolledBackAt).toLocaleString()}. Earlier verification runs
                remain in the history below.
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 rounded-md">
              <button
                type="button"
                onClick={() => setViewMode('diff')}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                  viewMode === 'diff'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Unified Diff
              </button>
              <button
                type="button"
                onClick={() => setViewMode('edit')}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors cursor-pointer whitespace-nowrap ${
                  viewMode === 'edit'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Edit Patch & Tests
              </button>
            </div>

            <button
              type="button"
              onClick={handleCopyDiff}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap cursor-pointer"
            >
              {copied ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  Copy Diff
                </>
              )}
            </button>

            <button
              type="button"
              onClick={handleDownloadDiff}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              Download .diff
            </button>

            <button
              type="button"
              onClick={onRollbackPatch}
              disabled={!canRollback || isVerifying || !canEdit}
              title={
                canRollback
                  ? 'Restore every file to its original code'
                  : 'The patch already matches the original code'
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 disabled:opacity-50 disabled:cursor-not-allowed rounded-md transition-colors whitespace-nowrap cursor-pointer disabled:hover:bg-amber-50"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              Roll Back Patch
            </button>
          </div>
        </div>

        {viewMode === 'diff' ? (
          <div
            className="bg-slate-900 text-slate-100 p-4 max-h-[380px] overflow-auto pane-scroll font-mono text-xs leading-relaxed"
            aria-label={`Unified diff for ${files.length} proposed file(s)`}
          >
            {diffRows.map((row, idx) => {
              let lineClass = 'text-slate-300';
              if (row.kind === 'file' || row.kind === 'hunk') {
                lineClass = 'text-blue-300 bg-blue-950/35';
              } else if (row.kind === 'added') {
                lineClass = 'text-emerald-300 bg-emerald-950/40';
              } else if (row.kind === 'removed') {
                lineClass = 'text-red-300 bg-red-950/40';
              }
              return (
                <div key={idx} className={`flex gap-2 px-2 py-0.5 ${lineClass}`}>
                  <span className="text-slate-500 select-none w-7 text-right shrink-0 tabular-nums">
                    {row.oldLineNumber ?? ''}
                  </span>
                  <span className="text-slate-500 select-none w-7 text-right shrink-0 tabular-nums">
                    {row.newLineNumber ?? ''}
                  </span>
                  <span className="whitespace-pre-wrap break-all">{row.text || ' '}</span>
                </div>
              );
            })}
          </div>
        ) : (
          <div>
            <div className="flex gap-1 overflow-x-auto px-3 pt-3 pb-1 bg-slate-50 border-b border-slate-200">
              {files.map((file, index) => (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => setActiveFileIndex(index)}
                  className={`px-2.5 py-1 text-xs font-mono rounded whitespace-nowrap transition-colors cursor-pointer ${
                    index === activeIndex
                      ? 'bg-white text-slate-900 border border-slate-200 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {file.path}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 xl:grid-cols-2 divide-y xl:divide-y-0 xl:divide-x divide-slate-200">
              <div className="p-4 space-y-2">
                <label className="block text-xs font-semibold text-slate-800">
                  Patched File ({activeFile?.path})
                </label>
                <textarea
                  rows={14}
                  value={activeFile?.patchedCode ?? ''}
                  onChange={(e) => updateActiveFile(e.target.value)}
                  readOnly={!canEdit}
                  spellCheck={false}
                  className="w-full p-3 text-xs font-mono bg-slate-900 text-slate-100 rounded-md border border-slate-700 focus:outline-none focus:border-blue-500 pane-scroll"
                />
              </div>
              <div className="p-4 space-y-4">
                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-slate-800">
                    Reproduction Test (must fail before, pass after)
                  </label>
                  <textarea
                    rows={7}
                    value={analysis.reproductionTestCode}
                    onChange={(e) => updateReproTest(e.target.value)}
                    readOnly={!canEdit}
                    spellCheck={false}
                    className="w-full p-3 text-xs font-mono bg-slate-900 text-slate-100 rounded-md border border-slate-700 focus:outline-none focus:border-blue-500 pane-scroll"
                  />
                </div>
                <div className="space-y-2">
                  <label className="block text-xs font-semibold text-slate-800">
                    Regression Test (optional · should pass before and after)
                  </label>
                  <textarea
                    rows={7}
                    value={analysis.regressionTestCode ?? ''}
                    onChange={(e) => updateRegressionTest(e.target.value)}
                    readOnly={!canEdit}
                    placeholder="Optional test for behavior that must keep working..."
                    spellCheck={false}
                    className="w-full p-3 text-xs font-mono bg-slate-900 text-slate-100 rounded-md border border-slate-700 focus:outline-none focus:border-blue-500 pane-scroll"
                  />
                </div>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Automated Verification Sandbox */}
      <section
        role="status"
        aria-busy={isVerifying}
        aria-label="Automated verification sandbox results"
        className="bg-white border border-slate-200 rounded-lg overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Automated Verification Sandbox
            </h3>
            <p className="text-xs text-slate-500">
              Runs the reproduction test in a restricted {languageLabel(language)} child
              process against the original code (expecting failure) and the patched files
              (proving recovery), then runs the optional regression suite on both.
            </p>
          </div>
          <button
            type="button"
            disabled={isVerifying || !canEdit}
            title={!canEdit ? 'Only the employee who owns this incident can run the sandbox.' : undefined}
            onClick={onRunVerification}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-400 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isVerifying ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                Running Sandbox...
              </>
            ) : (
              <>
                <FlaskConical className="w-3.5 h-3.5" aria-hidden="true" />
                {verification ? 'Re-run Sandbox' : 'Run Verification Sandbox'}
              </>
            )}
          </button>
        </div>

        {!verification && !isVerifying ? (
          <div className="p-8 text-center">
            <p className="text-xs text-slate-500">
              Click{' '}
              <span className="font-medium text-slate-800">
                Run Verification Sandbox
              </span>{' '}
              to prove the reproduction test fails before the patch and passes after the
              patch.
            </p>
          </div>
        ) : isVerifying ? (
          <div className="p-6 grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="h-36 bg-slate-100 rounded animate-pulse" />
            <div className="h-36 bg-slate-100 rounded animate-pulse" />
          </div>
        ) : (
          verification && (
            <div className="p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-slate-100 text-xs">
                <div className="inline-flex items-center gap-2 font-semibold">
                  {verification.verified ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 text-emerald-700" aria-hidden="true" />
                      <span className="text-emerald-700">
                        Verification Proof Complete — Original Failed, Patched Passed
                      </span>
                    </>
                  ) : (
                    <>
                      <XCircle className="w-4 h-4 text-red-700" aria-hidden="true" />
                      <span className="text-red-700">
                        Verification Incomplete — Review execution output below
                      </span>
                    </>
                  )}
                </div>
                <span className="font-mono text-slate-500 tabular-nums">
                  Executed {formatRanAt(verification.ranAt)}
                </span>
              </div>

              {verification.before.status === 'errored' && (
                <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
                  The test did not reproduce against the original code — nothing was
                  proven. Fix the runtime or compilation error before trusting this result.
                </p>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                {/* Before Fix */}
                <div className="border border-slate-200 rounded-md overflow-hidden">
                  <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs tabular-nums">
                    <span className="font-semibold text-slate-900">
                      Before Fix (Original Files)
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 font-mono font-semibold ${beforeBadge.toneClass}`}
                    >
                      {beforeBadge.label}
                      <span>· {verification.before.durationMs}ms</span>
                    </span>
                  </div>
                  <pre
                    aria-label="Sandbox output for the original code"
                    className="bg-slate-900 text-slate-100 p-3 text-xs font-mono max-h-52 overflow-auto pane-scroll whitespace-pre-wrap break-words"
                  >
                    {[
                      verification.before.stdout,
                      verification.before.stderr,
                    ]
                      .filter(Boolean)
                      .join('\n') || '(no output)'}
                  </pre>
                </div>

                {/* After Fix */}
                <div className="border border-slate-200 rounded-md overflow-hidden">
                  <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs tabular-nums">
                    <span className="font-semibold text-slate-900">
                      After Fix (Patched Files)
                    </span>
                    <span
                      className={`inline-flex items-center gap-1 font-mono font-semibold ${
                        verification.after.status === 'passed'
                          ? 'text-emerald-700'
                          : 'text-red-700'
                      }`}
                    >
                      {sideLabel(verification.after.status)}
                      <span>· {verification.after.durationMs}ms</span>
                    </span>
                  </div>
                  <pre
                    aria-label="Sandbox output for the patched code"
                    className="bg-slate-900 text-slate-100 p-3 text-xs font-mono max-h-52 overflow-auto pane-scroll whitespace-pre-wrap break-words"
                  >
                    {[verification.after.stdout, verification.after.stderr]
                      .filter(Boolean)
                      .join('\n') || '(no output)'}
                  </pre>
                </div>
              </div>

              <div className="border border-slate-200 rounded-md p-3 text-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <div>
                  <p className="font-semibold text-slate-900">Regression Suite</p>
                  <p className="text-slate-500">
                    {analysis.regressionTestCode?.trim()
                      ? 'Checks that existing behavior still passes in both variants.'
                      : 'No regression test supplied for this patch.'}
                  </p>
                </div>
                {verification.regression ? (
                  <div className="font-mono text-right space-y-0.5">
                    <p
                      className={
                        verification.regression.passed
                          ? 'text-emerald-700 font-semibold'
                          : 'text-red-700 font-semibold'
                      }
                    >
                      {verification.regression.passed ? 'REGRESSION PASSED' : 'REGRESSION FAILED'}
                    </p>
                    <p className="text-slate-500">
                      before {sideLabel(verification.regression.before.status)} · after{' '}
                      {sideLabel(verification.regression.after.status)}
                    </p>
                  </div>
                ) : (
                  <span className="text-slate-400">not run</span>
                )}
              </div>

              {verificationHistory.length > 0 && (
                <div className="border-t border-slate-100 pt-3 space-y-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-800">
                    <History className="w-3.5 h-3.5" aria-hidden="true" />
                    Verification history ({verificationHistory.length})
                  </div>
                  <ul className="space-y-1.5">
                    {verificationHistory.slice(0, 6).map((run, index) => (
                      <li
                        key={`${run.ranAt}-${index}`}
                        className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1 text-xs px-3 py-2 rounded-md border border-slate-200 bg-slate-50/60"
                      >
                        <span className="font-mono text-slate-600 tabular-nums">
                          {formatRanAt(run.ranAt)}
                          {run.language ? ` · ${languageLabel(run.language)}` : ''}
                        </span>
                        <span
                          className={`font-medium ${
                            run.verified ? 'text-emerald-700' : 'text-amber-700'
                          }`}
                        >
                          {run.verified ? 'Verified' : 'Not verified'}
                          {' · '}before {run.before.status} · after {run.after.status}
                          {run.regression
                            ? ` · regression ${run.regression.passed ? 'passed' : 'failed'}`
                            : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )
        )}
      </section>

      {/* Human-in-the-loop Approval Gate */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900">
            Manager Approval Gate
          </h3>
          <p className="text-xs text-slate-500">
            {status === 'approved' && approvedAt
              ? `Approved for release at ${new Date(approvedAt).toLocaleString()}. The pull request is now unlocked.`
              : status === 'approval_requested'
                ? isManager
                  ? 'The employee verified this patch and asked for your approval. Approving unlocks the pull request.'
                  : 'Waiting for the manager to approve this verified patch.'
                : !verification
                  ? 'Run the sandbox and get a verified result before approval can be requested.'
                  : !verification.verified
                    ? 'The sandbox did not prove this fix. Approval is blocked.'
                    : isManager
                      ? 'A patch is approved only after the employee requests approval of a verified fix.'
                      : 'The fix is verified. Request manager approval to unlock the pull request.'}
          </p>
        </div>

        {isManager ? (
          <div className="flex flex-col items-end gap-1 shrink-0">
            <button
              type="button"
              disabled={!canApprove || isApprovalBusy}
              onClick={onApprove}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer bg-blue-600 text-white hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed"
            >
              {isApprovalBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <ShieldCheck className="w-4 h-4" aria-hidden="true" />
              )}
              {status === 'approved' ? 'Approved' : 'Approve Fix'}
            </button>
            {status === 'approved' && (
              <span className="text-[11px] text-emerald-700 inline-flex items-center gap-1">
                <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                Approved — the employee can open the pull request
              </span>
            )}
          </div>
        ) : status === 'approved' ? (
          <span className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 whitespace-nowrap shrink-0">
            <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            Approved
          </span>
        ) : status === 'approval_requested' ? (
          <span className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-blue-50 text-blue-800 border border-blue-200 whitespace-nowrap shrink-0">
            <Hourglass className="w-4 h-4" aria-hidden="true" />
            Waiting for manager approval
          </span>
        ) : (
          <button
            type="button"
            disabled={!canRequestApproval || isApprovalBusy}
            onClick={onRequestApproval}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer bg-blue-600 text-white hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed"
          >
            {isApprovalBusy ? (
              <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
            ) : (
              <ShieldCheck className="w-4 h-4" aria-hidden="true" />
            )}
            Request Manager Approval
          </button>
        )}
      </section>

      {/* The pull-request hand-off belongs to the owning employee; managers approve only. */}
      {!isManager && (
        <PullRequestPanel
          incidentId={incidentId}
          incidentTitle={incidentTitle}
          analysis={analysis}
          verification={verification}
          status={status}
        />
      )}
    </div>
  );
}

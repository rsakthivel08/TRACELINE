import { ArrowUpRight, Play, ShieldAlert } from 'lucide-react';
import type { RootCauseAnalysis } from '../types/incident';

interface RootCausePanelProps {
  analysis?: RootCauseAnalysis;
  isAnalyzing: boolean;
  hasArtifacts: boolean;
  onRunInvestigation: () => void;
  onInspectCitation: (fileName: string, lineRange: string) => void;
  onGoToPatch: () => void;
}

export function RootCausePanel({
  analysis,
  isAnalyzing,
  hasArtifacts,
  onRunInvestigation,
  onInspectCitation,
  onGoToPatch,
}: RootCausePanelProps) {
  if (isAnalyzing) {
    return (
      <div className="space-y-6" aria-busy="true">
        <p className="sr-only" role="status">
          Investigation running. Correlating uploaded evidence.
        </p>
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
          <div className="h-5 w-64 bg-slate-200 rounded animate-pulse" />
          <div className="h-4 w-full bg-slate-100 rounded animate-pulse" />
          <div className="h-4 w-5/6 bg-slate-100 rounded animate-pulse" />
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-6 space-y-3">
          <div className="h-4 w-44 bg-slate-200 rounded animate-pulse" />
          {[1, 2, 3, 4].map((row) => (
            <div key={row} className="h-10 w-full bg-slate-100 rounded animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (!analysis) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-10 text-center">
        <p className="text-base font-semibold text-slate-900 mb-1">
          Root-cause diagnosis has not run yet
        </p>
        <p className="text-xs text-slate-500 max-w-md mx-auto mb-5">
          {hasArtifacts
            ? 'Run the autonomous on-call investigation to correlate uploaded logs, metrics, source code, and past runbooks into a cited causal chain and code patch.'
            : 'Upload at least one log, metric, source code, or runbook file in Artifacts & Telemetry first.'}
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

  return (
    <div className="space-y-6">
      {/* Executive Root Cause Summary */}
      <section className="bg-white border border-slate-200 rounded-lg p-6">
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <p className="text-xs font-medium text-red-700 inline-flex items-center gap-1.5 mb-1">
              <ShieldAlert className="w-3.5 h-3.5" aria-hidden="true" />
              {analysis.severityAssessment}
            </p>
            <h2 className="text-lg font-semibold text-slate-900">
              {analysis.rootCauseTitle}
            </h2>
          </div>
          <button
            type="button"
            onClick={onGoToPatch}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            Review Patch & Verify
            <ArrowUpRight className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 pt-4">
          <div className="lg:col-span-2 space-y-2">
            <h3 className="text-xs font-semibold text-slate-700">
              Root Cause Synthesis
            </h3>
            <p className="text-sm text-slate-700 leading-relaxed">
              {analysis.summary}
            </p>
          </div>
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-slate-700">
              Confidence & Target Files
            </h3>
            <p className="text-xs font-mono text-slate-900 bg-slate-100 px-2.5 py-1.5 rounded">
              {analysis.files && analysis.files.length > 1
                ? `${analysis.files.length} files · primary ${analysis.targetFile}`
                : analysis.targetFile}
            </p>
            <p className="text-xs text-slate-600 leading-relaxed">
              {analysis.confidenceRationale}
            </p>
          </div>
        </div>
      </section>

      {/* Causal Timeline */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-900">
            Causal Failure Timeline
          </h3>
        </div>
        <div className="divide-y divide-slate-100">
          {analysis.causalChain.map((step) => (
            <div
              key={step.stepNumber}
              className="px-6 py-3.5 grid grid-cols-1 md:grid-cols-12 gap-3 items-baseline text-sm"
            >
              <div className="md:col-span-3 flex items-center gap-3 text-xs tabular-nums">
                <span className="font-mono font-semibold text-slate-400">
                  {String(step.stepNumber).padStart(2, '0')}.
                </span>
                <span className="font-mono text-slate-700">
                  {step.timestampOrOffset}
                </span>
              </div>
              <div className="md:col-span-2 text-xs font-mono font-medium text-slate-800">
                {step.component}
              </div>
              <div className="md:col-span-5 text-xs text-slate-700 leading-relaxed">
                {step.observation}
              </div>
              <div className="md:col-span-2 text-xs font-mono text-slate-500 md:text-right truncate">
                {step.evidenceRef}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Cited Evidence & Matched Past Incidents */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">
              Cited Artifact Evidence
            </h3>
          </div>
          <div className="divide-y divide-slate-100">
            {analysis.evidenceCitations.map((cite, idx) => (
              <div key={`${cite.fileName}-${idx}`} className="p-4 space-y-2">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-mono font-semibold text-slate-900">
                    {cite.fileName} · lines {cite.lineRange}
                  </span>
                  <button
                    type="button"
                    onClick={() => onInspectCitation(cite.fileName, cite.lineRange)}
                    className="text-blue-700 hover:text-blue-800 font-medium whitespace-nowrap cursor-pointer"
                  >
                    Inspect file
                  </button>
                </div>
                <pre
                  aria-label={`Evidence excerpt from ${cite.fileName} lines ${cite.lineRange}`}
                  className="bg-slate-900 text-slate-100 rounded p-2.5 text-xs font-mono overflow-x-auto"
                >
                  {cite.excerpt}
                </pre>
                <p className="text-xs text-slate-600">{cite.significance}</p>
              </div>
            ))}
          </div>
        </section>

        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <h3 className="text-sm font-semibold text-slate-900">
                Matched Historical Incidents & Runbooks
              </h3>
            </div>
            {analysis.matchedPastIncidents.length === 0 ? (
              <p className="p-5 text-xs text-slate-500">
                No prior incident runbooks were matched in this bundle.
              </p>
            ) : (
              <div className="divide-y divide-slate-100">
                {analysis.matchedPastIncidents.map((match, idx) => (
                  <div key={`${match.incidentId}-${idx}`} className="p-4 space-y-1.5">
                    <p className="text-xs font-mono font-semibold text-slate-900">
                      {match.incidentId}
                    </p>
                    <p className="text-xs text-slate-600">{match.similarityNote}</p>
                    <p className="text-xs text-slate-800 font-medium">
                      Applied pattern: {match.appliedLesson}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-2">
            <h3 className="text-sm font-semibold text-slate-900">
              Safe Rollback Plan
            </h3>
            <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-line">
              {analysis.rollbackPlan}
            </p>
          </section>
        </div>
      </div>
    </div>
  );
}

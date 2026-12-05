import { Loader2, LogOut, Play, RotateCw, ShieldCheck, Wrench } from 'lucide-react';
import type { SessionUser } from '../types/auth';
import type { IncidentBundle, WorkbenchTab } from '../types/incident';

interface HeaderBarProps {
  incident: IncidentBundle;
  activeTab: WorkbenchTab;
  user: SessionUser;
  /** False when a manager is reviewing another employee's incident. */
  readOnly: boolean;
  onSelectTab: (tab: WorkbenchTab) => void;
  onRunInvestigation: () => void;
  isAnalyzing: boolean;
  onUpdateIncidentMeta: (patch: Partial<Pick<IncidentBundle, 'title' | 'service' | 'severity'>>) => void;
  onSignOut: () => void;
}

const TABS: Array<{ id: WorkbenchTab; label: string }> = [
  { id: 'artifacts', label: '01. Artifacts & Telemetry' },
  { id: 'root-cause', label: '02. Root Cause' },
  { id: 'patch', label: '03. Patch & Verification' },
  { id: 'postmortem', label: '04. Postmortem & Q&A' },
];

export function HeaderBar({
  incident,
  activeTab,
  user,
  readOnly,
  onSelectTab,
  onRunInvestigation,
  isAnalyzing,
  onUpdateIncidentMeta,
  onSignOut,
}: HeaderBarProps) {
  const hasArtifacts = incident.artifacts.length > 0;
  const hasAnalysis = Boolean(incident.analysis);
  const isManager = user.role === 'manager';
  const RoleIcon = isManager ? ShieldCheck : Wrench;

  return (
    <header className="bg-white border-b border-slate-200">
      <div className="px-6 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-xs text-slate-500 mb-1 tabular-nums">
            <span>Incidents</span>
            <span aria-hidden="true">/</span>
            <span className="font-mono font-medium text-slate-700">{incident.id}</span>
            {incident.ownerName && (
              <span className="text-slate-400">· owned by {incident.ownerName}</span>
            )}
            <span aria-hidden="true">/</span>
            <input
              type="text"
              aria-label="Service name"
              value={incident.service}
              readOnly={readOnly}
              onChange={(e) => onUpdateIncidentMeta({ service: e.target.value })}
              className="font-mono text-xs text-slate-700 bg-transparent border-b border-transparent hover:border-slate-300 focus:border-blue-600 focus:outline-none px-0.5 max-w-[180px] disabled:opacity-70"
            />
            <span aria-hidden="true">·</span>
            <select
              aria-label="Incident severity"
              value={incident.severity}
              disabled={readOnly}
              onChange={(e) =>
                onUpdateIncidentMeta({
                  severity: e.target.value as IncidentBundle['severity'],
                })
              }
              className="text-xs font-medium bg-transparent text-slate-700 focus:outline-none cursor-pointer disabled:cursor-not-allowed"
            >
              <option value="critical">Critical severity</option>
              <option value="high">High severity</option>
              <option value="medium">Medium severity</option>
            </select>
          </div>
          <input
            type="text"
            aria-label="Incident title"
            value={incident.title}
            readOnly={readOnly}
            onChange={(e) => onUpdateIncidentMeta({ title: e.target.value })}
            className="w-full text-xl font-semibold text-slate-900 font-display bg-transparent border-b border-transparent hover:border-slate-200 focus:border-blue-600 focus:outline-none truncate disabled:opacity-80"
          />
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            disabled={!hasArtifacts || isAnalyzing || readOnly}
            onClick={onRunInvestigation}
            title={
              readOnly
                ? 'Only the employee who owns this incident can run the investigation.'
                : undefined
            }
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600"
          >
            {isAnalyzing ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                Investigating...
              </>
            ) : hasAnalysis ? (
              <>
                <RotateCw className="w-4 h-4" aria-hidden="true" />
                Re-run Investigation
              </>
            ) : (
              <>
                <Play className="w-4 h-4" aria-hidden="true" />
                Run Investigation
              </>
            )}
          </button>

          <div className="flex items-center gap-2 pl-3 border-l border-slate-200">
            <RoleIcon
              className={`w-4 h-4 ${isManager ? 'text-emerald-700' : 'text-blue-700'}`}
              aria-hidden="true"
            />
            <div className="min-w-0">
              <p className="text-xs font-medium text-slate-900 truncate max-w-[140px]">
                {user.name}
              </p>
              <p className="text-[11px] text-slate-500 capitalize">
                {isManager ? 'Manager' : 'Employee'}
                {user.isDemo ? ' · demo' : ''}
              </p>
            </div>
            <button
              type="button"
              onClick={onSignOut}
              title="Sign out"
              aria-label="Sign out"
              className="p-1.5 rounded-md text-slate-400 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-600"
            >
              <LogOut className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>

      <div
        role="tablist"
        aria-label="Workbench"
        className="px-6 flex items-center gap-1 overflow-x-auto border-t border-slate-100 bg-slate-50/70"
      >
        {TABS.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`tab-${tab.id}`}
              aria-controls={`panel-${tab.id}`}
              aria-selected={isActive}
              tabIndex={isActive ? 0 : -1}
              onClick={() => onSelectTab(tab.id)}
              onKeyDown={(e) => {
                const index = TABS.findIndex((t) => t.id === tab.id);
                if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
                  e.preventDefault();
                  const delta = e.key === 'ArrowRight' ? 1 : -1;
                  const next = TABS[(index + delta + TABS.length) % TABS.length];
                  onSelectTab(next.id);
                  document.getElementById(`tab-${next.id}`)?.focus();
                }
              }}
              className={`px-3.5 py-2.5 text-xs font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-600 ${
                isActive
                  ? 'border-blue-600 text-blue-700 bg-white'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
    </header>
  );
}

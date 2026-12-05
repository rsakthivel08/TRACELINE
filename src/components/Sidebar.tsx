import { useRef } from 'react';
import {
  AlertOctagon,
  CheckCircle2,
  Download,
  FileSearch,
  FolderPlus,
  History,
  Hourglass,
  ShieldCheck,
  Terminal,
  Trash2,
  Upload,
} from 'lucide-react';
import type { IncidentBundle, IncidentStatus } from '../types/incident';

interface SidebarProps {
  incidents: IncidentBundle[];
  activeIncidentId: string;
  onSelectIncident: (id: string) => void;
  onCreateBlankIncident: () => void;
  onDeleteIncident: (id: string) => void;
  canDeleteIncident: (incident: IncidentBundle) => boolean;
  deletedCount: number;
  /** Managers see incidents owned by every employee. */
  showOwner: boolean;
  onRestoreIncidents: () => void;
  onExportIncident: () => void;
  onImportIncident: (file: File) => void;
}

function getStatusDisplay(status: IncidentStatus): {
  label: string;
  colorClass: string;
  Icon: typeof AlertOctagon;
} {
  switch (status) {
    case 'approved':
      return {
        label: 'Approved',
        colorClass: 'text-emerald-700',
        Icon: ShieldCheck,
      };
    case 'verified':
      return {
        label: 'Verified',
        colorClass: 'text-emerald-700',
        Icon: CheckCircle2,
      };
    case 'approval_requested':
      return {
        label: 'Awaiting Approval',
        colorClass: 'text-blue-700',
        Icon: Hourglass,
      };
    case 'patch_ready':
      return {
        label: 'Patch Ready',
        colorClass: 'text-amber-700',
        Icon: Terminal,
      };
    case 'investigating':
      return {
        label: 'Analyzing',
        colorClass: 'text-blue-700',
        Icon: FileSearch,
      };
    default:
      return {
        label: 'Open',
        colorClass: 'text-red-700',
        Icon: AlertOctagon,
      };
  }
}

export function Sidebar({
  incidents,
  activeIncidentId,
  onSelectIncident,
  onCreateBlankIncident,
  onDeleteIncident,
  canDeleteIncident,
  deletedCount,
  showOwner,
  onRestoreIncidents,
  onExportIncident,
  onImportIncident,
}: SidebarProps) {
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const restorableCount = deletedCount;

  return (
    <aside className="w-full lg:w-[264px] shrink-0 bg-white border-b lg:border-b-0 lg:border-r border-slate-200 flex flex-col lg:sticky lg:top-0 lg:h-screen lg:self-start">
      <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
        <span className="text-lg font-bold tracking-tight text-slate-900 font-display whitespace-nowrap">
          Traceline
        </span>
        <button
          type="button"
          onClick={onCreateBlankIncident}
          className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-600"
        >
          <FolderPlus className="w-3.5 h-3.5" aria-hidden="true" />
          New Incident
        </button>
      </div>

      <div className="px-4 py-3 border-b border-slate-100">
        <p className="text-xs font-medium text-slate-500">
          Incident Queue ({incidents.length})
        </p>
      </div>

      <nav
        aria-label="Incident queue"
        className="flex-1 overflow-y-auto pane-scroll divide-y divide-slate-100"
      >
        {incidents.map((incident) => {
          const isActive = incident.id === activeIncidentId;
          const { label, colorClass, Icon } = getStatusDisplay(incident.status);
          const errorSum = incident.artifacts.reduce(
            (sum, art) => sum + (art.summary.errorCount ?? 0),
            0
          );
          const titleId = `queue-title-${incident.id}`;

          return (
            <div key={incident.id} className="group relative">
            <button
              type="button"
              onClick={() => onSelectIncident(incident.id)}
              aria-current={isActive ? 'true' : undefined}
              aria-describedby={titleId}
              className={`w-full text-left px-4 py-3.5 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-blue-600 ${
                isActive ? 'bg-slate-100/90' : 'bg-white hover:bg-slate-50'
              }`}
            >
              <div className="flex items-center justify-between gap-2 text-xs mb-1">
                <span className="font-mono font-semibold text-slate-700 tabular-nums">
                  {incident.id}
                </span>
                <span
                  className={`inline-flex items-center gap-1 font-medium ${colorClass} whitespace-nowrap`}
                >
                  <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                  {label}
                </span>
              </div>

              <p
                id={titleId}
                className="text-sm font-medium text-slate-900 line-clamp-2 leading-snug mb-1.5"
              >
                {incident.title}
              </p>

              <div className="flex items-center gap-1.5 text-xs text-slate-500 tabular-nums truncate">
                <span className="truncate">{incident.service}</span>
                {showOwner && incident.ownerName && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{incident.ownerName}</span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span className="shrink-0">
                  {incident.artifacts.length}{' '}
                  {incident.artifacts.length === 1 ? 'file' : 'files'}
                </span>
                {errorSum > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-red-700 font-medium shrink-0">
                      {errorSum} err
                    </span>
                  </>
                )}
              </div>
            </button>
            {canDeleteIncident(incident) && (
              <button
                type="button"
                onClick={() => onDeleteIncident(incident.id)}
                aria-label={`Delete ${incident.id}`}
                aria-describedby={titleId}
                title="Delete incident"
                className="absolute bottom-2.5 right-3 p-1.5 rounded-md text-slate-400 hover:text-red-700 hover:bg-red-50 opacity-100 lg:opacity-0 lg:group-hover:opacity-100 focus-visible:opacity-100 transition-opacity cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-600"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
            </div>
          );
        })}
      </nav>

      <div className="px-4 py-3 border-t border-slate-200 space-y-2">
        <button
          type="button"
          onClick={onRestoreIncidents}
          disabled={restorableCount === 0}
          title={
            restorableCount === 0
              ? 'Nothing has been deleted from the queue'
              : `Bring back ${restorableCount} deleted incident${
                  restorableCount === 1 ? '' : 's'
                }`
          }
          className="w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-slate-100"
        >
          <History className="w-3.5 h-3.5" aria-hidden="true" />
          {restorableCount > 0
            ? `Restore deleted incidents (${restorableCount})`
            : 'Restore deleted incidents'}
        </button>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onExportIncident}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Export incident
          </button>
          <button
            type="button"
            onClick={() => importInputRef.current?.click()}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-600"
          >
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            Import
          </button>
          <input
            ref={importInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) onImportIncident(file);
              e.target.value = '';
            }}
          />
        </div>
      </div>
    </aside>
  );
}

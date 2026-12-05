import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, BellRing, Save, ShieldCheck, X } from 'lucide-react';
import { ArtifactsPanel } from './components/ArtifactsPanel';
import { AuthScreen } from './components/AuthScreen';
import { HeaderBar } from './components/HeaderBar';
import { PatchVerificationPanel } from './components/PatchVerificationPanel';
import { PostmortemChatPanel } from './components/PostmortemChatPanel';
import { RootCausePanel } from './components/RootCausePanel';
import { Sidebar } from './components/Sidebar';
import type { SessionUser } from './types/auth';
import type {
  ArtifactFile,
  ChatMessage,
  IncidentBundle,
  PatchFile,
  RootCauseAnalysis,
  SandboxExecutionSide,
  VerificationResult,
  WorkbenchTab,
} from './types/incident';
import { getAnalysisFiles, getAnalysisLanguage } from './utils/patchFiles';
import { computeUnifiedDiff } from './utils/unifiedDiff';

function sanitizeIncident(raw: unknown): IncidentBundle | null {
  if (!raw || typeof raw !== 'object') return null;
  const inc = raw as Partial<IncidentBundle>;
  if (typeof inc.id !== 'string' || !inc.id) return null;
  return {
    ...(inc as IncidentBundle),
    artifacts: Array.isArray(inc.artifacts) ? inc.artifacts : [],
    chatHistory: Array.isArray(inc.chatHistory) ? inc.chatHistory : [],
    title: typeof inc.title === 'string' ? inc.title : 'Untitled incident',
    service: typeof inc.service === 'string' ? inc.service : 'unknown-service',
    severity: inc.severity ?? 'high',
    status: inc.status ?? 'open',
    createdAt: typeof inc.createdAt === 'string' ? inc.createdAt : new Date().toISOString(),
    verificationHistory: Array.isArray(inc.verificationHistory)
      ? inc.verificationHistory
          .filter(
            (entry) => entry && typeof entry === 'object' && entry.before && entry.after
          )
          .slice(0, 10)
      : [],
  };
}

/** Keep the proof summary, but not hundreds of KB of output per past run. */
function compactForHistory(verification: VerificationResult): VerificationResult {
  const side = (value: SandboxExecutionSide): SandboxExecutionSide => ({
    ...value,
    stdout: value.stdout.slice(0, 4000),
    stderr: value.stderr.slice(0, 4000),
  });
  return {
    ...verification,
    before: side(verification.before),
    after: side(verification.after),
    regression: verification.regression
      ? {
          ...verification.regression,
          before: side(verification.regression.before),
          after: side(verification.regression.after),
        }
      : undefined,
  };
}

export default function App() {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [incidents, setIncidents] = useState<IncidentBundle[]>([]);
  const [deletedCount, setDeletedCount] = useState(0);
  const [activeIncidentId, setActiveIncidentId] = useState('');
  const [activeTab, setActiveTab] = useState<WorkbenchTab>('artifacts');
  const [selectedArtifactId, setSelectedArtifactId] = useState<string | null>(null);
  const [highlightedLine, setHighlightedLine] = useState<number | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isVerifying, setIsVerifying] = useState(false);
  const [isChatting, setIsChatting] = useState(false);
  const [isApprovalBusy, setIsApprovalBusy] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [chatError, setChatError] = useState<{ incidentId: string; message: string } | null>(
    null
  );

  // Last JSON we know the server has, so the debounced save only sends edits.
  const savedSnapshot = useRef<Map<string, string>>(new Map());
  const savingRef = useRef(false);
  const incidentsRef = useRef<IncidentBundle[]>([]);
  incidentsRef.current = incidents;

  const activeIncident =
    incidents.find((inc) => inc.id === activeIncidentId) ?? incidents[0];
  const isManager = user?.role === 'manager';
  const canEdit = activeIncident?.canEdit !== false;

  const loadIncidents = useCallback(async (preferredId?: string) => {
    try {
      const res = await fetch('/api/incidents');
      if (res.status === 401) {
        setUser(null);
        return;
      }
      const data = (await res.json().catch(() => null)) as {
        incidents?: unknown[];
        deletedCount?: number;
        error?: string;
      } | null;
      if (!res.ok) {
        setSyncError(data?.error ?? `Could not load your incidents (${res.status}).`);
        return;
      }
      const list = (Array.isArray(data?.incidents) ? data.incidents : [])
        .map(sanitizeIncident)
        .filter((inc): inc is IncidentBundle => inc !== null);
      setIncidents(list);
      setDeletedCount(typeof data?.deletedCount === 'number' ? data.deletedCount : 0);
      savedSnapshot.current = new Map(list.map((inc) => [inc.id, JSON.stringify(inc)]));
      setSyncError(null);
      setActiveIncidentId((prev) => {
        const wanted = preferredId ?? prev;
        return list.some((inc) => inc.id === wanted) ? wanted : list[0]?.id ?? '';
      });
    } catch (err) {
      setSyncError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch('/api/auth/me');
        if (res.ok) {
          const data = (await res.json()) as { user?: SessionUser };
          if (!cancelled && data.user) {
            setUser(data.user);
            await loadIncidents();
          }
        }
      } catch {
        // Offline: show the sign-in screen; the login call reports the error.
      } finally {
        if (!cancelled) setAuthReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadIncidents]);

  const flushIncidentChanges = useCallback(async () => {
    if (!user || savingRef.current) return;
    const dirty = incidentsRef.current.filter(
      (inc) =>
        inc.canEdit !== false &&
        savedSnapshot.current.get(inc.id) !== JSON.stringify(inc)
    );
    if (dirty.length === 0) return;
    savingRef.current = true;
    try {
      for (const inc of dirty) {
        try {
          const res = await fetch(`/api/incidents/${encodeURIComponent(inc.id)}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ incident: inc }),
          });
          if (res.status === 401) {
            setUser(null);
            return;
          }
          const data = (await res.json().catch(() => null)) as {
            incident?: IncidentBundle;
            error?: string;
          } | null;
          if (!res.ok || !data?.incident) {
            setSyncError(data?.error ?? `Could not save ${inc.id} (${res.status}).`);
            continue;
          }
          const saved = data.incident;
          const merged: IncidentBundle = {
            ...inc,
            status: saved.status,
            approvedAt: saved.approvedAt,
            approvalRequestedAt: saved.approvalRequestedAt,
            approvedBy: saved.approvedBy,
          };
          setIncidents((prev) =>
            prev.map((item) =>
              item.id === inc.id
                ? {
                    ...item,
                    status: merged.status,
                    approvedAt: merged.approvedAt,
                    approvalRequestedAt: merged.approvalRequestedAt,
                    approvedBy: merged.approvedBy,
                  }
                : item
            )
          );
          savedSnapshot.current.set(inc.id, JSON.stringify(merged));
          setSyncError(null);
        } catch (err) {
          setSyncError(err instanceof Error ? err.message : String(err));
        }
      }
    } finally {
      savingRef.current = false;
    }
  }, [user]);

  // Debounced write: typing no longer saves on each keystroke.
  useEffect(() => {
    if (!user) return;
    const timer = setTimeout(() => {
      void flushIncidentChanges();
    }, 700);
    return () => clearTimeout(timer);
  }, [incidents, user, flushIncidentChanges]);

  useEffect(() => {
    const flush = () => {
      void flushIncidentChanges();
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
    };
  }, [flushIncidentChanges]);

  function applyServerIncident(updated: IncidentBundle) {
    const clean = sanitizeIncident(updated);
    if (!clean) return;
    setIncidents((prev) => prev.map((inc) => (inc.id === clean.id ? clean : inc)));
    savedSnapshot.current.set(clean.id, JSON.stringify(clean));
  }

  function updateIncident(id: string, updater: (prev: IncidentBundle) => IncidentBundle) {
    setIncidents((prev) => prev.map((inc) => (inc.id === id ? updater(inc) : inc)));
  }

  function handleSelectIncident(id: string) {
    setActiveIncidentId(id);
    setSelectedArtifactId(null);
    setHighlightedLine(null);
    setErrorBanner(null);
    setChatError(null);
  }

  async function handleCreateBlankIncident() {
    setErrorBanner(null);
    try {
      const res = await fetch('/api/incidents', { method: 'POST' });
      const data = (await res.json().catch(() => null)) as {
        incident?: IncidentBundle;
        error?: string;
      } | null;
      if (!res.ok || !data?.incident) {
        throw new Error(data?.error ?? `Could not create an incident (${res.status}).`);
      }
      const incident = sanitizeIncident(data.incident);
      if (!incident) throw new Error('The server returned an invalid incident.');
      setIncidents((prev) => [incident, ...prev.filter((inc) => inc.id !== incident.id)]);
      savedSnapshot.current.set(incident.id, JSON.stringify(incident));
      setActiveIncidentId(incident.id);
      setActiveTab('artifacts');
      setSelectedArtifactId(null);
      setHighlightedLine(null);
      setChatError(null);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleDeleteIncident(id: string) {
    const target = incidents.find((inc) => inc.id === id);
    if (!target || target.canEdit === false) return;
    if (
      !window.confirm(
        `Delete ${target.id} "${target.title}"? You can restore it from the sidebar.`
      )
    ) {
      return;
    }
    try {
      const res = await fetch(`/api/incidents/${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(data?.error ?? `Could not delete ${id}.`);
      savedSnapshot.current.delete(id);
      const remaining = incidents.filter((inc) => inc.id !== id);
      setIncidents(remaining);
      setDeletedCount((prev) => prev + 1);
      if (id === activeIncidentId) {
        setActiveIncidentId(remaining[0]?.id ?? '');
        setSelectedArtifactId(null);
        setHighlightedLine(null);
        setErrorBanner(null);
        setChatError(null);
        setActiveTab('artifacts');
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleRestoreIncidents() {
    try {
      const res = await fetch('/api/incidents/restore', { method: 'POST' });
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      if (!res.ok) throw new Error(data?.error ?? 'Could not restore incidents.');
      await loadIncidents(activeIncident?.id);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  }

  function handleExportIncident() {
    if (!activeIncident) return;
    const payload = JSON.stringify(
      { version: 1, exportedAt: new Date().toISOString(), incident: activeIncident },
      null,
      2
    );
    const blob = new Blob([payload], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeIncident.id}-incident.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  async function handleImportIncident(file: File) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      setErrorBanner(`Could not import ${file.name}: it is not valid JSON.`);
      return;
    }

    const envelope = parsed as { incident?: unknown };
    const rawIncident =
      envelope && typeof envelope === 'object' && 'incident' in envelope
        ? envelope.incident
        : parsed;
    const incident = sanitizeIncident(rawIncident);
    if (!incident) {
      setErrorBanner(`Could not import ${file.name}: the incident payload is invalid.`);
      return;
    }
    if (incidents.some((inc) => inc.id === incident.id)) {
      if (!window.confirm(`Replace existing ${incident.id}?`)) return;
    }

    try {
      const res = await fetch('/api/incidents/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ incident }),
      });
      const data = (await res.json().catch(() => null)) as {
        incident?: IncidentBundle;
        error?: string;
      } | null;
      if (!res.ok || !data?.incident) {
        throw new Error(data?.error ?? `Could not import ${file.name}.`);
      }
      const stored = sanitizeIncident(data.incident);
      if (!stored) throw new Error('The server returned an invalid incident.');
      setIncidents((prev) => [stored, ...prev.filter((inc) => inc.id !== stored.id)]);
      savedSnapshot.current.set(stored.id, JSON.stringify(stored));
      setActiveIncidentId(stored.id);
      setSelectedArtifactId(stored.artifacts[0]?.id ?? null);
      setHighlightedLine(null);
      setErrorBanner(null);
      setChatError(null);
      setActiveTab('artifacts');
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  }

  function handleAddArtifacts(files: ArtifactFile[]) {
    if (!activeIncident || files.length === 0 || !canEdit) return;
    setErrorBanner(null);
    updateIncident(activeIncident.id, (inc) => ({
      ...inc,
      artifacts: [...inc.artifacts, ...files],
    }));
    setSelectedArtifactId(files[0].id);
    setHighlightedLine(null);
  }

  function handleRemoveArtifact(fileId: string) {
    if (!activeIncident || !canEdit) return;
    updateIncident(activeIncident.id, (inc) => ({
      ...inc,
      artifacts: inc.artifacts.filter((a) => a.id !== fileId),
    }));
    if (selectedArtifactId === fileId) {
      setSelectedArtifactId(null);
      setHighlightedLine(null);
    }
  }

  function handleUpdateIncidentMeta(
    patch: Partial<Pick<IncidentBundle, 'title' | 'service' | 'severity'>>
  ) {
    if (!activeIncident || !canEdit) return;
    updateIncident(activeIncident.id, (inc) => ({ ...inc, ...patch }));
  }

  async function handleRunInvestigation() {
    if (!activeIncident || activeIncident.artifacts.length === 0 || isAnalyzing || !canEdit) {
      return;
    }
    const targetId = activeIncident.id;
    setErrorBanner(null);
    setIsAnalyzing(true);
    updateIncident(targetId, (inc) => ({ ...inc, status: 'investigating' }));
    setActiveTab('root-cause');

    try {
      const res = await fetch('/api/incidents/analyze', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: activeIncident.title,
          service: activeIncident.service,
          severity: activeIncident.severity,
          artifacts: activeIncident.artifacts,
        }),
      });
      const data = (await res.json()) as {
        analysis?: RootCauseAnalysis;
        error?: string;
      };
      if (!res.ok || !data.analysis) {
        throw new Error(data.error || `Investigation failed (${res.status})`);
      }

      updateIncident(targetId, (inc) => ({
        ...inc,
        status: 'patch_ready',
        analysis: data.analysis,
        verification: undefined,
        approvedAt: undefined,
        approvalRequestedAt: undefined,
        approvedBy: undefined,
        rolledBackAt: undefined,
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorBanner(msg);
      updateIncident(targetId, (inc) => ({
        ...inc,
        status: inc.analysis ? 'patch_ready' : 'open',
      }));
    } finally {
      setIsAnalyzing(false);
    }
  }

  function handleInspectCitation(fileName: string, lineRange: string) {
    if (!activeIncident) return;
    const match = activeIncident.artifacts.find(
      (a) => a.name.toLowerCase() === fileName.toLowerCase()
    );
    if (match) {
      setSelectedArtifactId(match.id);
      const firstNum = parseInt(lineRange.match(/\d+/)?.[0] || '', 10);
      setHighlightedLine(Number.isFinite(firstNum) ? firstNum : null);
      setActiveTab('artifacts');
    }
  }

  function handleUpdatePatch(
    files: PatchFile[],
    reproTestCode: string,
    regressionTestCode: string
  ) {
    if (!activeIncident || !canEdit) return;
    updateIncident(activeIncident.id, (inc) => {
      if (!inc.analysis) return inc;
      const nextFiles = files.map((file) => ({
        ...file,
        unifiedDiff: computeUnifiedDiff(file.path, file.originalCode, file.patchedCode),
      }));
      const primary = nextFiles[0];
      return {
        ...inc,
        status: 'patch_ready',
        verification: undefined,
        approvedAt: undefined,
        approvalRequestedAt: undefined,
        rolledBackAt: undefined,
        analysis: {
          ...inc.analysis,
          files: nextFiles,
          targetFile: primary?.path ?? inc.analysis.targetFile,
          originalCode: primary?.originalCode ?? inc.analysis.originalCode,
          patchedCode: primary?.patchedCode ?? inc.analysis.patchedCode,
          unifiedDiff: nextFiles.map((file) => file.unifiedDiff).join('\n'),
          reproductionTestCode: reproTestCode,
          regressionTestCode: regressionTestCode.trim() || undefined,
        },
      };
    });
  }

  function handleRollbackPatch() {
    if (!activeIncident || !canEdit) return;
    updateIncident(activeIncident.id, (inc) => {
      if (!inc.analysis) return inc;
      const files = getAnalysisFiles(inc.analysis).map((file) => ({
        ...file,
        patchedCode: file.originalCode,
        unifiedDiff: computeUnifiedDiff(file.path, file.originalCode, file.originalCode),
      }));
      const primary = files[0];
      return {
        ...inc,
        status: 'patch_ready',
        verification: undefined,
        approvedAt: undefined,
        approvalRequestedAt: undefined,
        rolledBackAt: new Date().toISOString(),
        analysis: {
          ...inc.analysis,
          files,
          targetFile: primary?.path ?? inc.analysis.targetFile,
          originalCode: primary?.originalCode ?? inc.analysis.originalCode,
          patchedCode: primary?.originalCode ?? inc.analysis.patchedCode,
          unifiedDiff: files.map((file) => file.unifiedDiff).join('\n'),
        },
      };
    });
  }

  async function handleRunVerification() {
    if (!activeIncident || !activeIncident.analysis || isVerifying || !canEdit) return;
    const targetId = activeIncident.id;
    setErrorBanner(null);
    setIsVerifying(true);

    try {
      const files = getAnalysisFiles(activeIncident.analysis);
      const res = await fetch('/api/incidents/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language: getAnalysisLanguage(activeIncident.analysis),
          files: files.map((file) => ({
            path: file.path,
            originalCode: file.originalCode,
            patchedCode: file.patchedCode,
          })),
          reproductionTestCode: activeIncident.analysis.reproductionTestCode,
          regressionTestCode:
            activeIncident.analysis.regressionTestCode?.trim() || undefined,
        }),
      });
      const data = (await res.json()) as {
        verification?: VerificationResult;
        error?: string;
      };
      if (!res.ok || !data.verification) {
        throw new Error(data.error || `Sandbox verification failed (${res.status})`);
      }

      updateIncident(targetId, (inc) => ({
        ...inc,
        status: data.verification!.verified ? 'verified' : 'patch_ready',
        verification: data.verification,
        verificationHistory: [
          compactForHistory(data.verification!),
          ...(inc.verificationHistory ?? []),
        ].slice(0, 10),
        approvedAt: undefined,
        approvalRequestedAt: undefined,
        rolledBackAt: undefined,
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setErrorBanner(msg);
    } finally {
      setIsVerifying(false);
    }
  }

  async function handleRequestApproval() {
    if (!activeIncident || isApprovalBusy || !canEdit) return;
    setIsApprovalBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch(
        `/api/incidents/${encodeURIComponent(activeIncident.id)}/request-approval`,
        { method: 'POST' }
      );
      const data = (await res.json().catch(() => null)) as {
        incident?: IncidentBundle;
        error?: string;
      } | null;
      if (!res.ok || !data?.incident) {
        throw new Error(data?.error ?? `Could not request approval (${res.status}).`);
      }
      applyServerIncident(data.incident);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setIsApprovalBusy(false);
    }
  }

  async function handleApproveFix() {
    if (!activeIncident || isApprovalBusy || !isManager) return;
    setIsApprovalBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch(
        `/api/incidents/${encodeURIComponent(activeIncident.id)}/approve`,
        { method: 'POST' }
      );
      const data = (await res.json().catch(() => null)) as {
        incident?: IncidentBundle;
        error?: string;
      } | null;
      if (!res.ok || !data?.incident) {
        throw new Error(data?.error ?? `Could not approve the fix (${res.status}).`);
      }
      applyServerIncident(data.incident);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setIsApprovalBusy(false);
    }
  }

  async function handleSendChatMessage(
    question: string,
    options: { appendUser?: boolean } = {}
  ) {
    if (!activeIncident) return;
    const targetId = activeIncident.id;
    const appendUser = options.appendUser ?? true;
    setChatError(null);

    if (appendUser) {
      const userMsg: ChatMessage = {
        id: `u-${Date.now()}`,
        role: 'user',
        content: question,
        timestamp: new Date().toISOString(),
      };
      updateIncident(targetId, (inc) => ({
        ...inc,
        chatHistory: [...inc.chatHistory, userMsg],
      }));
    }

    setIsChatting(true);
    setErrorBanner(null);

    try {
      const res = await fetch('/api/incidents/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          incidentTitle: activeIncident.title,
          service: activeIncident.service,
          artifacts: activeIncident.artifacts,
          analysis: activeIncident.analysis,
          verification: activeIncident.verification,
          question,
          history: activeIncident.chatHistory,
        }),
      });
      const data = (await res.json()) as { reply?: string; error?: string };
      if (!res.ok || !data.reply) {
        throw new Error(data.error || `Chat request failed (${res.status})`);
      }

      const assistantMsg: ChatMessage = {
        id: `a-${Date.now()}`,
        role: 'assistant',
        content: data.reply,
        timestamp: new Date().toISOString(),
      };
      updateIncident(targetId, (inc) => ({
        ...inc,
        chatHistory: [...inc.chatHistory, assistantMsg],
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setChatError({ incidentId: targetId, message: msg });
    } finally {
      setIsChatting(false);
    }
  }

  function handleRetryChat() {
    if (!activeIncident) return;
    const lastUserMessage = [...activeIncident.chatHistory]
      .reverse()
      .find((msg) => msg.role === 'user');
    if (!lastUserMessage) return;
    void handleSendChatMessage(lastUserMessage.content, { appendUser: false });
  }

  async function handleSignedIn(nextUser: SessionUser) {
    setUser(nextUser);
    setErrorBanner(null);
    await loadIncidents();
  }

  async function handleSignOut() {
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // Signing out locally still clears the session view.
    }
    savedSnapshot.current.clear();
    setUser(null);
    setIncidents([]);
    setActiveIncidentId('');
    setDeletedCount(0);
    setActiveTab('artifacts');
    setSelectedArtifactId(null);
    setHighlightedLine(null);
    setChatError(null);
    setSyncError(null);
  }

  if (!authReady) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <p className="text-sm text-slate-500">Loading Traceline...</p>
      </div>
    );
  }

  if (!user) {
    return <AuthScreen onSignedIn={(nextUser) => void handleSignedIn(nextUser)} />;
  }

  const pendingApprovals = isManager
    ? incidents.filter((inc) => inc.status === 'approval_requested')
    : [];
  const approvedForEmployee = !isManager
    ? incidents.filter((inc) => inc.status === 'approved' && inc.canEdit !== false)
    : [];

  return (
    <div className="min-h-screen flex flex-col lg:flex-row bg-slate-50 text-slate-900">
      <Sidebar
        incidents={incidents}
        activeIncidentId={activeIncident?.id ?? ''}
        onSelectIncident={handleSelectIncident}
        onCreateBlankIncident={() => void handleCreateBlankIncident()}
        onDeleteIncident={(id) => void handleDeleteIncident(id)}
        canDeleteIncident={(incident) => incident.canEdit !== false}
        deletedCount={deletedCount}
        showOwner={isManager === true}
        onRestoreIncidents={() => void handleRestoreIncidents()}
        onExportIncident={handleExportIncident}
        onImportIncident={(file) => void handleImportIncident(file)}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        {activeIncident ? (
          <HeaderBar
            incident={activeIncident}
            activeTab={activeTab}
            user={user}
            readOnly={!canEdit}
            onSelectTab={setActiveTab}
            onRunInvestigation={() => void handleRunInvestigation()}
            isAnalyzing={isAnalyzing}
            onUpdateIncidentMeta={handleUpdateIncidentMeta}
            onSignOut={() => void handleSignOut()}
          />
        ) : (
          <header className="bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between gap-4">
            <div>
              <p className="text-lg font-semibold text-slate-900 font-display">Traceline</p>
              <p className="text-xs text-slate-500">
                {user.name} · {isManager ? 'Manager' : 'Employee'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md cursor-pointer"
            >
              Sign out
            </button>
          </header>
        )}

        <main
          role="tabpanel"
          id={`panel-${activeTab}`}
          aria-labelledby={`tab-${activeTab}`}
          className="flex-1 p-6 max-w-[1280px] w-full mx-auto"
        >
          {syncError && (
            <div
              role="status"
              className="mb-5 px-4 py-3 bg-amber-50 border border-amber-200 rounded-lg flex items-start gap-2 text-xs text-amber-900"
            >
              <Save className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{syncError}</span>
            </div>
          )}

          {pendingApprovals.length > 0 && (
            <div
              role="status"
              className="mb-5 px-4 py-3 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-900 space-y-1.5"
            >
              <p className="font-semibold inline-flex items-center gap-2">
                <BellRing className="w-4 h-4 text-blue-700" aria-hidden="true" />
                {pendingApprovals.length} verified patch
                {pendingApprovals.length === 1 ? '' : 'es'} waiting for your approval
              </p>
              <div className="flex flex-wrap gap-2">
                {pendingApprovals.map((inc) => (
                  <button
                    key={inc.id}
                    type="button"
                    onClick={() => {
                      handleSelectIncident(inc.id);
                      setActiveTab('patch');
                    }}
                    className="px-2.5 py-1 rounded-md bg-white border border-blue-200 hover:border-blue-400 font-medium cursor-pointer"
                  >
                    {inc.id} · {inc.ownerName ?? 'employee'}
                  </button>
                ))}
              </div>
            </div>
          )}

          {approvedForEmployee.length > 0 && (
            <div
              role="status"
              className="mb-5 px-4 py-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-900 space-y-1.5"
            >
              <p className="font-semibold inline-flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-emerald-700" aria-hidden="true" />
                Approved fixes ready for a pull request
              </p>
              <div className="flex flex-wrap gap-2">
                {approvedForEmployee.map((inc) => (
                  <button
                    key={inc.id}
                    type="button"
                    onClick={() => {
                      handleSelectIncident(inc.id);
                      setActiveTab('patch');
                    }}
                    className="px-2.5 py-1 rounded-md bg-white border border-emerald-200 hover:border-emerald-400 font-medium cursor-pointer"
                  >
                    {inc.id} · approved
                  </button>
                ))}
              </div>
            </div>
          )}

          {errorBanner && (
            <div
              role="alert"
              className="mb-5 px-4 py-3 bg-red-50 border border-red-200 rounded-lg flex items-start justify-between gap-3 text-xs text-red-800"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{errorBanner}</span>
              </div>
              <button
                type="button"
                aria-label="Dismiss error"
                onClick={() => setErrorBanner(null)}
                className="text-red-600 hover:text-red-900 cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          )}

          {!activeIncident ? (
            <div className="bg-white border border-slate-200 rounded-lg p-10 text-center">
              <p className="text-base font-semibold text-slate-900 mb-1">
                No incident in this queue yet
              </p>
              <p className="text-xs text-slate-500 max-w-md mx-auto mb-5">
                Create an incident, upload the logs, metrics and code, then run the
                investigation. {isManager
                  ? 'Employees prepare and verify the patch; you only approve the fix.'
                  : 'When the sandbox proves the fix, ask your manager to approve it.'}
              </p>
              <button
                type="button"
                onClick={() => void handleCreateBlankIncident()}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-md cursor-pointer"
              >
                Create Incident
              </button>
            </div>
          ) : (
            <>
              {activeTab === 'artifacts' && (
                <ArtifactsPanel
                  artifacts={activeIncident.artifacts}
                  selectedArtifactId={selectedArtifactId}
                  highlightedLine={highlightedLine}
                  onSelectArtifact={(id) => {
                    setSelectedArtifactId(id);
                    setHighlightedLine(null);
                  }}
                  onAddArtifacts={handleAddArtifacts}
                  onRemoveArtifact={handleRemoveArtifact}
                  readOnly={!canEdit}
                />
              )}

              {activeTab === 'root-cause' && (
                <RootCausePanel
                  analysis={activeIncident.analysis}
                  isAnalyzing={isAnalyzing}
                  hasArtifacts={activeIncident.artifacts.length > 0}
                  onRunInvestigation={() => void handleRunInvestigation()}
                  onInspectCitation={handleInspectCitation}
                  onGoToPatch={() => setActiveTab('patch')}
                />
              )}

              {activeTab === 'patch' && (
                <PatchVerificationPanel
                  incidentId={activeIncident.id}
                  incidentTitle={activeIncident.title}
                  status={activeIncident.status}
                  approvedAt={activeIncident.approvedAt}
                  analysis={activeIncident.analysis}
                  verification={activeIncident.verification}
                  verificationHistory={activeIncident.verificationHistory ?? []}
                  rolledBackAt={activeIncident.rolledBackAt}
                  isAnalyzing={isAnalyzing}
                  isVerifying={isVerifying}
                  hasArtifacts={activeIncident.artifacts.length > 0}
                  onRunInvestigation={() => void handleRunInvestigation()}
                  onUpdatePatch={handleUpdatePatch}
                  onRunVerification={() => void handleRunVerification()}
                  onRequestApproval={() => void handleRequestApproval()}
                  onApprove={() => void handleApproveFix()}
                  onRollbackPatch={handleRollbackPatch}
                  role={user.role}
                  canEdit={canEdit}
                  isApprovalBusy={isApprovalBusy}
                />
              )}

              {activeTab === 'postmortem' && (
                <PostmortemChatPanel
                  incident={activeIncident}
                  onSendChatMessage={handleSendChatMessage}
                  isChatting={isChatting}
                  chatError={
                    chatError && chatError.incidentId === activeIncident.id
                      ? chatError.message
                      : null
                  }
                  onRetryChat={handleRetryChat}
                />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ExternalLink,
  GitPullRequest,
  KeyRound,
  Loader2,
  Lock,
} from 'lucide-react';
import type {
  IncidentStatus,
  RootCauseAnalysis,
  VerificationResult,
} from '../types/incident';
import { getAnalysisFiles, getAnalysisLanguage, languageLabel } from '../utils/patchFiles';

type GitProvider = 'github' | 'gitlab';

interface IntegrationConfig {
  signedIn?: boolean;
  github: { configured: boolean; repository: string | null };
  gitlab: { configured: boolean; repository: string | null };
}

interface TokenStatus {
  github: { saved: boolean };
  gitlab: { saved: boolean };
}

interface PullRequestPanelProps {
  incidentId: string;
  incidentTitle: string;
  analysis: RootCauseAnalysis;
  verification?: VerificationResult;
  status: IncidentStatus;
}

interface PullRequestResult {
  url: string;
  provider: GitProvider;
}

function defaultTitle(incidentId: string, analysis: RootCauseAnalysis): string {
  return `${incidentId}: ${analysis.rootCauseTitle}`;
}

export function PullRequestPanel({
  incidentId,
  incidentTitle,
  analysis,
  verification,
  status,
}: PullRequestPanelProps) {
  const [provider, setProvider] = useState<GitProvider>('github');
  const [config, setConfig] = useState<IntegrationConfig | null>(null);
  const [tokens, setTokens] = useState<TokenStatus | null>(null);
  const [tokenDraft, setTokenDraft] = useState('');
  const [savingToken, setSavingToken] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [repository, setRepository] = useState('');
  const [baseBranch, setBaseBranch] = useState('main');
  const [branchName, setBranchName] = useState(
    `traceline/${incidentId.toLowerCase()}-fix`
  );
  const [title, setTitle] = useState(() => defaultTitle(incidentId, analysis));
  const [isCreating, setIsCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<PullRequestResult | null>(null);

  const isApproved = status === 'approved';
  const tokenSaved = tokens?.[provider]?.saved === true;

  useEffect(() => {
    let cancelled = false;
    fetch('/api/integrations/config')
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json()) as IntegrationConfig;
      })
      .then((data) => {
        if (!cancelled && data) setConfig(data);
      })
      .catch(() => {
        // The server may be unreachable; the attempt below reports the real error.
      });
    fetch('/api/integrations/token')
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json()) as TokenStatus;
      })
      .then((data) => {
        if (!cancelled && data) setTokens(data);
      })
      .catch(() => {
        // Reported when a pull request is attempted.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!config) return;
    setRepository(config[provider]?.repository ?? '');
  }, [config, provider]);

  useEffect(() => {
    setTitle(defaultTitle(incidentId, analysis));
  }, [incidentId, analysis.rootCauseTitle]);

  useEffect(() => {
    setTokenDraft('');
    setTokenError(null);
  }, [provider]);

  async function handleSaveToken() {
    if (!tokenDraft.trim() || savingToken) return;
    setSavingToken(true);
    setTokenError(null);
    try {
      const response = await fetch('/api/integrations/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, token: tokenDraft.trim() }),
      });
      const data = (await response.json()) as { saved?: boolean; error?: string };
      if (!response.ok || !data.saved) {
        throw new Error(data.error || `Could not save the token (${response.status})`);
      }
      setTokens((prev) => ({
        github: prev?.github ?? { saved: false },
        gitlab: prev?.gitlab ?? { saved: false },
        [provider]: { saved: true },
      } as TokenStatus));
      setTokenDraft('');
      const refreshed = await fetch('/api/integrations/config');
      if (refreshed.ok) setConfig((await refreshed.json()) as IntegrationConfig);
    } catch (err) {
      setTokenError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingToken(false);
    }
  }

  const selectedConfig = config?.[provider];
  const notConfigured = config !== null && !selectedConfig?.configured;
  const canCreate =
    isApproved &&
    tokenSaved &&
    !notConfigured &&
    repository.trim().length > 0 &&
    baseBranch.trim().length > 0 &&
    branchName.trim().length > 0 &&
    title.trim().length > 0 &&
    !isCreating;

  async function handleCreatePullRequest() {
    if (!canCreate) return;
    setIsCreating(true);
    setError(null);
    setResult(null);

    const files = getAnalysisFiles(analysis);
    const verificationLines = verification
      ? [
          `- ${verification.verified ? 'Verified' : 'Not verified'}`,
          `- Original: ${verification.before.status} (${verification.before.durationMs}ms)`,
          `- Patched: ${verification.after.status} (${verification.after.durationMs}ms)`,
          verification.regression
            ? `- Regression: ${verification.regression.passed ? 'passed' : 'failed'}`
            : null,
        ]
          .filter(Boolean)
          .join('\n')
      : 'Not verified.';

    const body = `## Incident ${incidentId}: ${incidentTitle}

${analysis.summary}

### Root cause
${analysis.rootCauseTitle}

### Verification (${languageLabel(getAnalysisLanguage(analysis))})
${verificationLines}

### Manager approval
Approved by the on-call manager. The pull request is opened only after this approval.

### Rollback plan
${analysis.rollbackPlan}

### Changed files
${files.map((file) => `- \`${file.path}\``).join('\n')}

Generated by Traceline from the approved patch.`;

    try {
      const response = await fetch('/api/integrations/pull-request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          incidentId,
          provider,
          repository: repository.trim(),
          baseBranch: baseBranch.trim(),
          branchName: branchName.trim(),
          title: title.trim(),
          body,
          files: files.map((file) => ({
            path: file.path,
            content: file.patchedCode,
          })),
        }),
      });
      const data = (await response.json()) as {
        url?: string;
        provider?: GitProvider;
        error?: string;
      };
      if (!response.ok || !data.url) {
        throw new Error(data.error || `Pull request failed (${response.status})`);
      }
      setResult({ url: data.url, provider: data.provider ?? provider });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsCreating(false);
    }
  }

  return (
    <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="px-5 py-4 border-b border-slate-200">
        <h3 className="text-sm font-semibold text-slate-900 inline-flex items-center gap-2">
          <GitPullRequest className="w-4 h-4" aria-hidden="true" />
          Open a Pull Request
        </h3>
        <p className="text-xs text-slate-500">
          The employee enters their Git token once; it is encrypted and stored per
          account. The server commits the approved patch to a new branch and opens the
          pull request.
        </p>
      </div>

      <div className="p-5 space-y-4">
        {!isApproved && (
          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2 flex items-start gap-2">
            <Lock className="w-3.5 h-3.5 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
            <span>
              The pull-request action unlocks only once the app shows{' '}
              <span className="font-semibold">Approved</span> next to this incident.
              {verification?.verified
                ? ' This patch is verified; ask your manager to approve it.'
                : ' The sandbox must verify the patch first.'}
            </span>
          </p>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Provider
            </label>
            <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md w-fit">
              {(['github', 'gitlab'] as const).map((option) => (
                <button
                  key={option}
                  type="button"
                  onClick={() => setProvider(option)}
                  className={`px-3 py-1 text-xs font-medium rounded transition-colors cursor-pointer ${
                    provider === option
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {option === 'github' ? 'GitHub' : 'GitLab'}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Repository
            </label>
            <input
              type="text"
              value={repository}
              onChange={(e) => setRepository(e.target.value)}
              placeholder={
                provider === 'github' ? 'owner/repository' : 'group/project'
              }
              spellCheck={false}
              className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white focus:outline-none focus:border-blue-600"
            />
          </div>
        </div>

        {/* One-time, per-account token */}
        <div className="border border-slate-200 rounded-md p-3.5 bg-slate-50/70">
          <div className="flex items-start gap-2">
            <KeyRound className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="text-xs font-semibold text-slate-900">
                {provider === 'github' ? 'GitHub' : 'GitLab'} token
              </p>
              {tokenSaved ? (
                <p className="text-xs text-emerald-700 inline-flex items-center gap-1 mt-1">
                  <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                  Saved for your account. It is stored permanently and never asked for
                  again.
                </p>
              ) : (
                <>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Enter it once — it is encrypted on the server and reused for every
                    pull request.
                  </p>
                  <div className="flex flex-col sm:flex-row gap-2 mt-2">
                    <input
                      type="password"
                      value={tokenDraft}
                      onChange={(e) => setTokenDraft(e.target.value)}
                      placeholder={
                        provider === 'github'
                          ? 'ghp_... (repo scope)'
                          : 'glpat-... (api scope)'
                      }
                      autoComplete="off"
                      spellCheck={false}
                      className="flex-1 px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white focus:outline-none focus:border-blue-600"
                    />
                    <button
                      type="button"
                      disabled={savingToken || !tokenDraft.trim()}
                      onClick={() => void handleSaveToken()}
                      className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-500 rounded-md cursor-pointer disabled:cursor-not-allowed whitespace-nowrap"
                    >
                      {savingToken ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      ) : (
                        <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
                      )}
                      Save once
                    </button>
                  </div>
                </>
              )}
              {tokenError && (
                <p className="text-xs text-red-700 mt-1.5">{tokenError}</p>
              )}
            </div>
          </div>
        </div>

        {notConfigured && (
          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
            {provider === 'github'
              ? 'No GitHub token is saved for this account yet.'
              : 'No GitLab token is saved for this account yet.'}
          </p>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Base branch
            </label>
            <input
              type="text"
              value={baseBranch}
              onChange={(e) => setBaseBranch(e.target.value)}
              spellCheck={false}
              className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white focus:outline-none focus:border-blue-600"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              New branch
            </label>
            <input
              type="text"
              value={branchName}
              onChange={(e) => setBranchName(e.target.value)}
              spellCheck={false}
              className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md bg-white focus:outline-none focus:border-blue-600"
            />
          </div>
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1">
            Pull request title
          </label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md bg-white focus:outline-none focus:border-blue-600"
          />
        </div>

        {error && (
          <div
            role="alert"
            className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-md px-3 py-2 flex items-start gap-2"
          >
            <AlertCircle className="w-3.5 h-3.5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{error}</span>
          </div>
        )}

        {result && (
          <div
            role="status"
            className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md px-3 py-2 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2"
          >
            <span className="inline-flex items-center gap-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
              Pull request opened on {result.provider === 'github' ? 'GitHub' : 'GitLab'}.
            </span>
            <a
              href={result.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 font-medium text-emerald-800 underline hover:text-emerald-900"
            >
              Open pull request
              <ExternalLink className="w-3 h-3" aria-hidden="true" />
            </a>
          </div>
        )}

        <div className="flex items-center justify-between gap-3">
          <p className="text-xs text-slate-500">
            {getAnalysisFiles(analysis).length}{' '}
            {getAnalysisFiles(analysis).length === 1 ? 'file' : 'files'} will be
            committed.
          </p>
          <button
            type="button"
            disabled={!canCreate}
            onClick={() => void handleCreatePullRequest()}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 disabled:bg-slate-300 disabled:text-slate-500 rounded-md transition-colors whitespace-nowrap cursor-pointer disabled:cursor-not-allowed"
          >
            {isCreating ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                Creating pull request...
              </>
            ) : (
              <>
                <GitPullRequest className="w-3.5 h-3.5" aria-hidden="true" />
                Create Pull Request
              </>
            )}
          </button>
        </div>
      </div>
    </section>
  );
}

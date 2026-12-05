import { useState } from 'react';
import type { FormEvent } from 'react';
import {
  AlertCircle,
  ArrowRight,
  Loader2,
  ShieldCheck,
  UserRound,
  Wrench,
} from 'lucide-react';
import type { SessionUser, UserRole } from '../types/auth';

interface AuthScreenProps {
  onSignedIn: (user: SessionUser) => void;
}

const DEMO_PASSWORD = 'TraceDemo!23';
const DEMO_ACCOUNTS: Array<{
  role: UserRole;
  email: string;
  label: string;
  note: string;
  Icon: typeof UserRound;
}> = [
  {
    role: 'employee',
    email: 'demo.employee@traceline.dev',
    label: 'Demo employee',
    note: 'Uploads evidence, prepares the patch and verifies it in the sandbox.',
    Icon: Wrench,
  },
  {
    role: 'manager',
    email: 'demo.manager@traceline.dev',
    label: 'Demo manager',
    note: 'Reviews every incident and clicks the approve fix action.',
    Icon: ShieldCheck,
  },
];

export function AuthScreen({ onSignedIn }: AuthScreenProps) {
  const [mode, setMode] = useState<'sign-in' | 'create'>('sign-in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<UserRole>('employee');
  const [inviteCode, setInviteCode] = useState('');
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function finish(res: globalThis.Response) {
    const data = (await res.json().catch(() => null)) as {
      user?: SessionUser;
      error?: string;
    } | null;
    if (!res.ok || !data?.user) {
      setError(data?.error || `Sign-in failed (${res.status}).`);
      return;
    }
    onSignedIn(data.user);
  }

  async function signIn(emailValue: string, passwordValue: string) {
    if (isBusy) return;
    setError(null);
    setIsBusy(true);
    try {
      await finish(
        await fetch('/api/auth/login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: emailValue, password: passwordValue }),
        })
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsBusy(false);
    }
  }

  async function createAccount(event: FormEvent) {
    event.preventDefault();
    if (isBusy) return;
    setError(null);
    setIsBusy(true);
    try {
      await finish(
        await fetch('/api/auth/register', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, name, role, inviteCode }),
        })
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsBusy(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4 py-10">
      <div className="w-full max-w-4xl grid grid-cols-1 lg:grid-cols-2 bg-white border border-slate-200 rounded-xl overflow-hidden shadow-sm">
        <div className="px-6 py-8 border-b lg:border-b-0 lg:border-r border-slate-200 bg-slate-900 text-slate-100">
          <p className="text-2xl font-bold tracking-tight font-display">Traceline</p>
          <p className="text-sm text-slate-300 mt-1">
            Autonomous AI on-call engineer with a human approval gate.
          </p>

          <ol className="mt-6 space-y-4 text-sm">
            <li className="flex gap-3">
              <span className="font-mono text-xs text-slate-400 pt-0.5">01</span>
              <span>
                <span className="font-semibold text-white">Employee</span> uploads logs,
                metrics and code, then prepares the patch and verifies it in the sandbox.
              </span>
            </li>
            <li className="flex gap-3">
              <span className="font-mono text-xs text-slate-400 pt-0.5">02</span>
              <span>
                <span className="font-semibold text-white">Manager</span> reviews the
                incident and has one action: approve the fix.
              </span>
            </li>
            <li className="flex gap-3">
              <span className="font-mono text-xs text-slate-400 pt-0.5">03</span>
              <span>
                Only after the app shows{' '}
                <span className="font-semibold text-emerald-300">Approved</span> can the
                employee open a pull request.
              </span>
            </li>
          </ol>

          <div className="mt-8">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-400 mb-2">
              Sample accounts for the judges
            </p>
            <div className="space-y-2">
              {DEMO_ACCOUNTS.map((account) => (
                <button
                  key={account.email}
                  type="button"
                  disabled={isBusy}
                  onClick={() => void signIn(account.email, DEMO_PASSWORD)}
                  className="w-full text-left px-3 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-60 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-blue-400"
                >
                  <span className="flex items-center gap-2 text-xs font-semibold text-white">
                    <account.Icon className="w-3.5 h-3.5" aria-hidden="true" />
                    {account.label}
                    <span className="ml-auto font-mono font-normal text-slate-400">
                      {account.email}
                    </span>
                  </span>
                  <span className="block text-xs text-slate-400 mt-1">{account.note}</span>
                </button>
              ))}
            </div>
            <p className="text-xs text-slate-500 mt-2">
              Shared demo password:{' '}
              <span className="font-mono text-slate-300">{DEMO_PASSWORD}</span>
            </p>
          </div>
        </div>

        <div className="px-6 py-8">
          <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md w-fit mb-5">
            {(['sign-in', 'create'] as const).map((option) => (
              <button
                key={option}
                type="button"
                onClick={() => {
                  setMode(option);
                  setError(null);
                }}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer ${
                  mode === option
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {option === 'sign-in' ? 'Sign in' : 'Create account'}
              </button>
            ))}
          </div>

          <h1 className="text-lg font-semibold text-slate-900">
            {mode === 'sign-in' ? 'Sign in to Traceline' : 'Create your account'}
          </h1>
          <p className="text-xs text-slate-500 mt-1 mb-5">
            {mode === 'sign-in'
              ? 'Your incidents and approved patches are tied to your account.'
              : 'Pick the role you will use during the incident.'}
          </p>

          <form
            className="space-y-4"
            onSubmit={(event) => {
              if (mode === 'sign-in') {
                event.preventDefault();
                void signIn(email, password);
              } else {
                void createAccount(event);
              }
            }}
          >
            {mode === 'create' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1" htmlFor="auth-name">
                  Full name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoComplete="name"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:border-blue-600"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1" htmlFor="auth-email">
                Work email
              </label>
              <input
                id="auth-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:border-blue-600"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1" htmlFor="auth-password">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete={mode === 'sign-in' ? 'current-password' : 'new-password'}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md bg-white focus:outline-none focus:border-blue-600"
              />
            </div>

            {mode === 'create' && (
              <>
                <div>
                  <span className="block text-xs font-medium text-slate-700 mb-1">Role</span>
                  <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md w-fit">
                    {(['employee', 'manager'] as const).map((option) => (
                      <button
                        key={option}
                        type="button"
                        onClick={() => setRole(option)}
                        className={`px-3 py-1.5 text-xs font-medium rounded transition-colors cursor-pointer ${
                          role === option
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {option === 'employee' ? 'Employee' : 'Manager'}
                      </button>
                    ))}
                  </div>
                </div>

                {role === 'manager' && (
                  <div>
                    <label
                      className="block text-xs font-medium text-slate-700 mb-1"
                      htmlFor="auth-invite"
                    >
                      Manager invite code (if required)
                    </label>
                    <input
                      id="auth-invite"
                      type="text"
                      value={inviteCode}
                      onChange={(e) => setInviteCode(e.target.value)}
                      className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md bg-white focus:outline-none focus:border-blue-600"
                    />
                  </div>
                )}
              </>
            )}

            {error && (
              <div
                role="alert"
                className="text-xs text-red-800 bg-red-50 border border-red-200 rounded-md px-3 py-2 flex items-start gap-2"
              >
                <AlertCircle className="w-3.5 h-3.5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="submit"
              disabled={isBusy}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 disabled:text-slate-500 rounded-md transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              {isBusy ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <ArrowRight className="w-4 h-4" aria-hidden="true" />
              )}
              {mode === 'sign-in' ? 'Sign in' : 'Create account'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}

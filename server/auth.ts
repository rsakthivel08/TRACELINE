import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import * as db from './db.ts';
import { getPresetIncidents } from '../src/data/presetIncidents.ts';

export const DEMO_PASSWORD = 'TraceDemo!23';
export const DEMO_EMPLOYEE_EMAIL = 'demo.employee@traceline.dev';
export const DEMO_MANAGER_EMAIL = 'demo.manager@traceline.dev';

const COOKIE_NAME = 'tl_session';
const sessionDays = Number(process.env.SESSION_TTL_DAYS || 7);
const SESSION_TTL_MS =
  (Number.isFinite(sessionDays) && sessionDays > 0 ? sessionDays : 7) *
  24 *
  60 *
  60 *
  1000;

// --- Passwords ---------------------------------------------------------

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, salt, hash] = stored.split('$');
  if (scheme !== 'scrypt' || !salt || !hash) return false;
  try {
    const expected = Buffer.from(hash, 'hex');
    const actual = crypto.scryptSync(password, salt, expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch {
    return false;
  }
}

// --- Sessions ----------------------------------------------------------

function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    cookies[name] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return cookies;
}

export function readSessionToken(req: Request): string | null {
  return parseCookies(req.headers.cookie)[COOKIE_NAME] || null;
}

function cookieAttributes(): string {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `Path=/; HttpOnly; SameSite=Lax${secure}`;
}

export function startSession(res: Response, userId: string): void {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  db.createSession(hashToken(token), userId, expiresAt);
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${token}; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}; ${cookieAttributes()}`
  );
}

export function endSession(req: Request, res: Response): void {
  const token = readSessionToken(req);
  if (token) db.deleteSession(hashToken(token));
  res.setHeader('Set-Cookie', `${COOKIE_NAME}=; Max-Age=0; ${cookieAttributes()}`);
}

/** Resolve the signed-in user from the session cookie, expiring stale sessions. */
export function currentUser(req: Request): db.UserRecord | null {
  const token = readSessionToken(req);
  if (!token) return null;
  const tokenHash = hashToken(token);
  const session = db.findSession(tokenHash);
  if (!session) return null;
  if (new Date(session.expiresAt).getTime() <= Date.now()) {
    db.deleteSession(tokenHash);
    return null;
  }
  return db.findUserById(session.userId);
}

export function requireUser(req: Request, res: Response): db.UserRecord | null {
  const user = currentUser(req);
  if (!user) {
    res.status(401).json({ error: 'Sign in to continue.' });
    return null;
  }
  return user;
}

export function requireManager(req: Request, res: Response): db.UserRecord | null {
  const user = requireUser(req, res);
  if (!user) return null;
  if (user.role !== 'manager') {
    res.status(403).json({ error: 'Only a manager can perform this action.' });
    return null;
  }
  return user;
}

// --- Login throttling --------------------------------------------------

const MAX_ATTEMPTS = 5;
const WINDOW_MS = 10 * 60 * 1000;
const attempts = new Map<string, { count: number; resetAt: number }>();

/** Attempts left before the lockout; 0 means the account is locked out now. */
export function loginThrottleRemaining(key: string): number {
  const entry = attempts.get(key.toLowerCase());
  if (!entry) return MAX_ATTEMPTS;
  if (entry.resetAt <= Date.now()) {
    attempts.delete(key.toLowerCase());
    return MAX_ATTEMPTS;
  }
  return Math.max(0, MAX_ATTEMPTS - entry.count);
}

export function recordLoginFailure(key: string): void {
  const id = key.toLowerCase();
  const entry = attempts.get(id);
  if (!entry || entry.resetAt <= Date.now()) {
    attempts.set(id, { count: 1, resetAt: Date.now() + WINDOW_MS });
    return;
  }
  entry.count += 1;
}

export function clearLoginFailures(key: string): void {
  attempts.delete(key.toLowerCase());
}

// --- Validation --------------------------------------------------------

export const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normalizeEmail(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

export function normalizeName(value: unknown): string {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
}

export function publicUser(user: db.UserRecord) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    isDemo: user.isDemo,
  };
}

// --- Demo seeds --------------------------------------------------------

export function seedDemoAccounts(): void {
  const seeds: Array<{ email: string; name: string; role: db.Role }> = [
    { email: DEMO_EMPLOYEE_EMAIL, name: 'Demo Employee', role: 'employee' },
    { email: DEMO_MANAGER_EMAIL, name: 'Demo Manager', role: 'manager' },
  ];

  for (const seed of seeds) {
    if (db.findUserByEmail(seed.email)) continue;
    db.createUser({
      email: seed.email,
      name: seed.name,
      role: seed.role,
      passwordHash: hashPassword(DEMO_PASSWORD),
      isDemo: true,
    });
    console.log(`Seeded demo ${seed.role} account: ${seed.email}`);
  }

  const employee = db.findUserByEmail(DEMO_EMPLOYEE_EMAIL);
  if (employee && db.countIncidentsForOwner(employee.id) === 0) {
    for (const incident of getPresetIncidents()) {
      // Demo incidents start unanalysed so the full investigation still runs.
      db.insertIncidentRecord(employee, { ...incident, status: 'open', analysis: undefined }, 'open');
    }
    console.log('Seeded the demo employee incident queue with the sample incidents.');
  }
}

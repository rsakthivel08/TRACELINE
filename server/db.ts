import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import type { IncidentBundle } from '../src/types/incident.ts';

// `node:sqlite` ships with Node 22.5+; use require so the server does not need
// extra type packages when it is compiled to server.js.
const require = createRequire(import.meta.url);

interface StatementLike {
  run(...params: unknown[]): { changes?: number; lastInsertRowid?: number | bigint };
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
}

interface DatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): StatementLike;
  close(): void;
}

export type Role = 'employee' | 'manager';

export interface UserRecord {
  id: string;
  email: string;
  name: string;
  role: Role;
  passwordHash: string;
  createdAt: string;
  isDemo: boolean;
}

export interface IncidentRow {
  id: string;
  ownerId: string;
  ownerName: string;
  payload: string;
  status: string;
  approvedBy: string | null;
  approvedAt: string | null;
  verificationVerified: boolean;
  updatedAt: string;
}

export interface TokenRow {
  ciphertext: string;
  iv: string;
  tag: string;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const DB_PATH = path.join(DATA_DIR, 'traceline.db');

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('employee', 'manager')),
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  is_demo INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS incidents (
  id TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL,
  verification_verified INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL,
  approved_by TEXT,
  approved_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT,
  PRIMARY KEY (id, owner_id)
);

CREATE INDEX IF NOT EXISTS incidents_owner_idx ON incidents (owner_id, deleted_at);

CREATE TABLE IF NOT EXISTS tokens (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL CHECK (provider IN ('github', 'gitlab')),
  ciphertext TEXT NOT NULL,
  iv TEXT NOT NULL,
  tag TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (user_id, provider)
);
`;

let database: DatabaseLike | null = null;

export function getDatabase(): DatabaseLike {
  if (database) return database;
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const { DatabaseSync } = require('node:sqlite') as {
    DatabaseSync: new (databasePath: string) => DatabaseLike;
  };
  database = new DatabaseSync(DB_PATH);
  database.exec(SCHEMA);
  return database;
}

function nowIso(): string {
  return new Date().toISOString();
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : value == null ? '' : String(value);
}

function toUser(row: unknown): UserRecord | null {
  if (!row || typeof row !== 'object') return null;
  const raw = row as Record<string, unknown>;
  const id = asString(raw.id);
  const email = asString(raw.email);
  if (!id || !email) return null;
  return {
    id,
    email,
    name: asString(raw.name) || email,
    role: raw.role === 'manager' ? 'manager' : 'employee',
    passwordHash: asString(raw.password_hash),
    createdAt: asString(raw.created_at),
    isDemo: Number(raw.is_demo) === 1,
  };
}

function toIncident(row: unknown): IncidentRow | null {
  if (!row || typeof row !== 'object') return null;
  const raw = row as Record<string, unknown>;
  const id = asString(raw.id);
  const ownerId = asString(raw.owner_id);
  if (!id || !ownerId) return null;
  return {
    id,
    ownerId,
    ownerName: asString(raw.owner_name) || asString(raw.email) || 'Unknown employee',
    payload: asString(raw.payload),
    status: asString(raw.status) || 'open',
    approvedBy: raw.approved_by ? asString(raw.approved_by) : null,
    approvedAt: raw.approved_at ? asString(raw.approved_at) : null,
    verificationVerified: Number(raw.verification_verified) === 1,
    updatedAt: asString(raw.updated_at),
  };
}

// --- Users -------------------------------------------------------------

export function findUserByEmail(email: string): UserRecord | null {
  const row = getDatabase()
    .prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE')
    .get(email.trim());
  return toUser(row);
}

export function findUserById(id: string): UserRecord | null {
  const row = getDatabase().prepare('SELECT * FROM users WHERE id = ?').get(id);
  return toUser(row);
}

export function createUser(input: {
  email: string;
  name: string;
  role: Role;
  passwordHash: string;
  isDemo?: boolean;
}): UserRecord {
  const record: UserRecord = {
    id: crypto.randomUUID(),
    email: input.email.trim().toLowerCase(),
    name: input.name.trim(),
    role: input.role,
    passwordHash: input.passwordHash,
    createdAt: nowIso(),
    isDemo: Boolean(input.isDemo),
  };
  getDatabase()
    .prepare(
      'INSERT INTO users (id, email, name, role, password_hash, created_at, is_demo) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
    .run(
      record.id,
      record.email,
      record.name,
      record.role,
      record.passwordHash,
      record.createdAt,
      record.isDemo ? 1 : 0
    );
  return record;
}

// --- Sessions ----------------------------------------------------------

export function createSession(
  tokenHash: string,
  userId: string,
  expiresAt: string
): void {
  const db = getDatabase();
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso());
  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
  ).run(tokenHash, userId, nowIso(), expiresAt);
}

export function findSession(
  tokenHash: string
): { userId: string; expiresAt: string } | null {
  const row = getDatabase()
    .prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?')
    .get(tokenHash);
  if (!row || typeof row !== 'object') return null;
  const raw = row as Record<string, unknown>;
  const userId = asString(raw.user_id);
  if (!userId) return null;
  return { userId, expiresAt: asString(raw.expires_at) };
}

export function deleteSession(tokenHash: string): void {
  getDatabase().prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
}

// --- Incidents ---------------------------------------------------------

function selectIncidentSql(where: string): string {
  return `SELECT i.id, i.owner_id, i.payload, i.status, i.approved_by, i.approved_at,
                 i.verification_verified, i.updated_at, u.name AS owner_name
          FROM incidents i JOIN users u ON u.id = i.owner_id
          WHERE i.deleted_at IS NULL AND ${where}`;
}

export function listIncidentRows(user: UserRecord): IncidentRow[] {
  const db = getDatabase();
  const sql =
    user.role === 'manager'
      ? `${selectIncidentSql('1 = 1')} ORDER BY i.created_at DESC`
      : `${selectIncidentSql('i.owner_id = ?')} ORDER BY i.created_at DESC`;
  const rows = user.role === 'manager' ? db.prepare(sql).all() : db.prepare(sql).all(user.id);
  return rows.map(toIncident).filter((row): row is IncidentRow => row !== null);
}

/** Owners read their own incidents; managers can read any non-deleted incident. */
export function findIncidentRow(user: UserRecord, id: string): IncidentRow | null {
  const db = getDatabase();
  const row =
    user.role === 'manager'
      ? db.prepare(selectIncidentSql('i.id = ?')).get(id)
      : db.prepare(selectIncidentSql('i.id = ? AND i.owner_id = ?')).get(id, user.id);
  return toIncident(row);
}

export function findOwnedIncidentRow(
  user: UserRecord,
  id: string
): IncidentRow | null {
  const row = getDatabase()
    .prepare(selectIncidentSql('i.id = ? AND i.owner_id = ?'))
    .get(id, user.id);
  return toIncident(row);
}

export function nextBlankIncidentId(ownerId: string): string {
  const rows = getDatabase()
    .prepare('SELECT id FROM incidents WHERE owner_id = ?')
    .all(ownerId);
  let max = 500;
  for (const row of rows) {
    const id = asString((row as Record<string, unknown>).id);
    const match = /^INC-(\d+)$/.exec(id);
    if (!match) continue;
    const value = Number(match[1]);
    if (Number.isFinite(value) && value >= 500) max = Math.max(max, value);
  }
  return `INC-${max + 1}`;
}

export function insertIncidentRecord(
  user: UserRecord,
  bundle: IncidentBundle,
  status: string
): IncidentRow {
  const timestamp = nowIso();
  const id = bundle.id;
  const existing = getDatabase()
    .prepare('SELECT 1 AS found FROM incidents WHERE id = ? AND owner_id = ?')
    .get(id, user.id);
  const payload = JSON.stringify(bundle);
  if (existing) {
    // Re-importing replaces the archived copy (including a soft delete marker).
    getDatabase()
      .prepare(
        `UPDATE incidents
         SET status = ?, payload = ?, verification_verified = ?, updated_at = ?, deleted_at = NULL,
             approved_by = NULL, approved_at = NULL
         WHERE id = ? AND owner_id = ?`
      )
      .run(
        status,
        payload,
        bundle.verification?.verified ? 1 : 0,
        timestamp,
        id,
        user.id
      );
  } else {
    getDatabase()
      .prepare(
        `INSERT INTO incidents (id, owner_id, status, verification_verified, payload, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        user.id,
        status,
        bundle.verification?.verified ? 1 : 0,
        payload,
        timestamp,
        timestamp
      );
  }
  const row = findOwnedIncidentRow(user, id);
  if (!row) throw new Error('Could not read the saved incident back.');
  return row;
}

/** Only the employee who owns an incident may save it. */
export function updateIncidentRecord(
  user: UserRecord,
  id: string,
  bundle: IncidentBundle,
  status: string
): IncidentRow | null {
  getDatabase()
    .prepare(
      `UPDATE incidents
       SET status = ?, payload = ?, verification_verified = ?, updated_at = ?
       WHERE id = ? AND owner_id = ? AND deleted_at IS NULL`
    )
    .run(
      status,
      JSON.stringify(bundle),
      bundle.verification?.verified ? 1 : 0,
      nowIso(),
      id,
      user.id
    );
  return findOwnedIncidentRow(user, id);
}

function rewritePayloadStatus(
  id: string,
  ownerId: string,
  status: string,
  extra: Record<string, unknown>
): void {
  const row = getDatabase()
    .prepare('SELECT payload FROM incidents WHERE id = ? AND owner_id = ?')
    .get(id, ownerId);
  if (!row || typeof row !== 'object') return;
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(asString((row as Record<string, unknown>).payload)) as Record<
      string,
      unknown
    >;
  } catch {
    parsed = {};
  }
  const payload = JSON.stringify({ ...parsed, status, ...extra });
  getDatabase()
    .prepare('UPDATE incidents SET payload = ? WHERE id = ? AND owner_id = ?')
    .run(payload, id, ownerId);
}

/** The employee asks the manager to review a verified patch. */
export function requestIncidentApproval(
  user: UserRecord,
  id: string
): IncidentRow | null {
  const current = findOwnedIncidentRow(user, id);
  if (!current || !current.verificationVerified) return null;
  const requestedAt = nowIso();
  getDatabase()
    .prepare(
      "UPDATE incidents SET status = 'approval_requested', updated_at = ? WHERE id = ? AND owner_id = ?"
    )
    .run(requestedAt, id, user.id);
  rewritePayloadStatus(id, user.id, 'approval_requested', {
    approvalRequestedAt: requestedAt,
    approvedAt: undefined,
  });
  return findOwnedIncidentRow(user, id);
}

/** The manager's only write: approve a verified patch that asked for review. */
export function approveIncident(
  managerId: string,
  id: string
): IncidentRow | null {
  const db = getDatabase();
  const row = db
    .prepare(
      "SELECT owner_id FROM incidents WHERE id = ? AND deleted_at IS NULL AND status = 'approval_requested' AND verification_verified = 1"
    )
    .get(id);
  if (!row || typeof row !== 'object') return null;
  const ownerId = asString((row as Record<string, unknown>).owner_id);
  const approvedAt = nowIso();
  db.prepare(
    "UPDATE incidents SET status = 'approved', approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ? AND owner_id = ?"
  ).run(managerId, approvedAt, approvedAt, id, ownerId);
  rewritePayloadStatus(id, ownerId, 'approved', { approvedAt });
  return toIncident(db.prepare(selectIncidentSql('i.id = ? AND i.owner_id = ?')).get(id, ownerId));
}

export function softDeleteIncident(user: UserRecord, id: string): boolean {
  const result = getDatabase()
    .prepare(
      'UPDATE incidents SET deleted_at = ? WHERE id = ? AND owner_id = ? AND deleted_at IS NULL'
    )
    .run(nowIso(), id, user.id);
  return Number(result.changes ?? 0) > 0;
}

export function restoreIncidents(user: UserRecord): number {
  const result = getDatabase()
    .prepare(
      'UPDATE incidents SET deleted_at = NULL WHERE owner_id = ? AND deleted_at IS NOT NULL'
    )
    .run(user.id);
  return Number(result.changes ?? 0);
}

export function countDeletedIncidents(user: UserRecord): number {
  const row = getDatabase()
    .prepare(
      'SELECT COUNT(*) AS total FROM incidents WHERE owner_id = ? AND deleted_at IS NOT NULL'
    )
    .get(user.id);
  const total = row && typeof row === 'object' ? Number((row as Record<string, unknown>).total) : 0;
  return Number.isFinite(total) ? total : 0;
}

export function countIncidentsForOwner(ownerId: string): number {
  const row = getDatabase()
    .prepare(
      'SELECT COUNT(*) AS total FROM incidents WHERE owner_id = ? AND deleted_at IS NULL'
    )
    .get(ownerId);
  const total = row && typeof row === 'object' ? Number((row as Record<string, unknown>).total) : 0;
  return Number.isFinite(total) ? total : 0;
}

// --- Per-user token vault ----------------------------------------------

export function getTokenRow(userId: string, provider: string): TokenRow | null {
  const row = getDatabase()
    .prepare(
      'SELECT ciphertext, iv, tag FROM tokens WHERE user_id = ? AND provider = ?'
    )
    .get(userId, provider);
  if (!row || typeof row !== 'object') return null;
  const raw = row as Record<string, unknown>;
  const ciphertext = asString(raw.ciphertext);
  const iv = asString(raw.iv);
  const tag = asString(raw.tag);
  if (!ciphertext || !iv || !tag) return null;
  return { ciphertext, iv, tag };
}

export function saveTokenRow(
  userId: string,
  provider: string,
  encrypted: TokenRow
): void {
  getDatabase()
    .prepare(
      `INSERT INTO tokens (user_id, provider, ciphertext, iv, tag, created_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, provider) DO UPDATE SET
         ciphertext = excluded.ciphertext,
         iv = excluded.iv,
         tag = excluded.tag,
         created_at = excluded.created_at`
    )
    .run(userId, provider, encrypted.ciphertext, encrypted.iv, encrypted.tag, nowIso());
}

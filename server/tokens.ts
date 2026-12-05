import crypto from 'node:crypto';
import * as db from './db.ts';

export type TokenProvider = 'github' | 'gitlab';

let fallbackKey: Buffer | null = null;

/**
 * Tokens are encrypted with a server-side key and never readable back through
 * the API. A missing key still works locally, but the key must be stable to
 * decrypt tokens after a restart.
 */
function encryptionKey(): Buffer {
  const raw = process.env.TOKEN_ENCRYPTION_KEY?.trim();
  if (raw && raw.length >= 16) {
    return crypto.createHash('sha256').update(raw).digest();
  }
  if (!fallbackKey) {
    fallbackKey = crypto.randomBytes(32);
    console.warn(
      'TOKEN_ENCRYPTION_KEY is not set: saved Git tokens will not survive a server restart.'
    );
  }
  return fallbackKey;
}

export function isTokenProvider(value: unknown): value is TokenProvider {
  return value === 'github' || value === 'gitlab';
}

export function saveToken(
  userId: string,
  provider: TokenProvider,
  token: string
): void {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(token.trim(), 'utf8'), cipher.final()]);
  db.saveTokenRow(userId, provider, {
    ciphertext: ciphertext.toString('base64'),
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
  });
}

export function getToken(userId: string, provider: TokenProvider): string | null {
  const row = db.getTokenRow(userId, provider);
  if (!row) return null;
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      encryptionKey(),
      Buffer.from(row.iv, 'base64')
    );
    decipher.setAuthTag(Buffer.from(row.tag, 'base64'));
    const token = Buffer.concat([
      decipher.update(Buffer.from(row.ciphertext, 'base64')),
      decipher.final(),
    ]).toString('utf8');
    return token.trim() || null;
  } catch {
    return null;
  }
}

export function hasToken(userId: string, provider: TokenProvider): boolean {
  return getToken(userId, provider) !== null;
}

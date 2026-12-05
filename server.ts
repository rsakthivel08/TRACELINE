import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import type { GenerateContentConfig, Schema } from '@google/genai';
import * as esbuild from 'esbuild';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { computeUnifiedDiff } from './src/utils/unifiedDiff.ts';
import type { IncidentBundle } from './src/types/incident.ts';
import * as db from './server/db.ts';
import * as auth from './server/auth.ts';
import * as vault from './server/tokens.ts';

const execFileAsync = promisify(execFile);
const PORT = Number(process.env.PORT || 3000);
const MODEL_ID = process.env.GEMINI_MODEL?.trim() || 'gemini-4-hydrogen';
const HOST = process.env.HOST?.trim() || '127.0.0.1';
const MAX_CODE_BYTES = 512 * 1024;
const MAX_TEST_BYTES = 128 * 1024;
const MAX_PATCH_FILES = 6;
const MAX_PATCH_TOTAL_BYTES = 1024 * 1024;
const MAX_PATH_LENGTH = 200;
const SANDBOX_LANGUAGES = ['typescript', 'python', 'go', 'java'] as const;
type SandboxLanguage = (typeof SANDBOX_LANGUAGES)[number];
// `npm run dev` runs the .ts entry through tsx; `npm start` runs the compiled server.js.
const isCompiledRuntime = !process.argv[1]?.endsWith('.ts');
const isProduction = process.env.NODE_ENV
  ? process.env.NODE_ENV === 'production'
  : isCompiledRuntime;

interface IncomingArtifact {
  id: string;
  name: string;
  category: 'logs' | 'metrics' | 'code' | 'runbook';
  sizeBytes: number;
  content: string;
  summary?: {
    lineCount?: number;
    errorCount?: number;
    warnCount?: number;
    metricKeys?: string[];
  };
}

type Thinking = 'high' | 'medium';

interface LlmRequest {
  prompt: string;
  system?: string;
  thinking: Thinking;
  json?: { geminiSchema: Schema; validate: (text: string) => void };
}

interface LlmProvider {
  name: string;
  retries: number;
  generate(req: LlmRequest): Promise<string>;
}

class AllProvidersFailedError extends Error {
  readonly attempts: string[];

  constructor(attempts: string[]) {
    super(`All AI providers failed. ${attempts.join(' | ')}`);
    this.attempts = attempts;
  }
}

const envValue = (name: string): string | undefined => {
  const value = process.env[name]?.trim();
  return value && !value.startsWith('MY_') ? value : undefined;
};

function toJsonSchemaText(schema: Schema): string {
  return JSON.stringify(schema, (key, value) =>
    key === 'type' && typeof value === 'string' ? value.toLowerCase() : value
  );
}

function parseJsonLoose(text: string): unknown {
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
    throw new Error('response was not valid JSON');
  }
}

const REQUIRED_STRING_FIELDS = [
  'summary',
  'severityAssessment',
  'rootCauseTitle',
  'confidenceRationale',
  'rollbackPlan',
  'reproductionTestCode',
  'postmortemDraft',
] as const;
const REQUIRED_LIST_FIELDS = ['causalChain', 'evidenceCitations', 'matchedPastIncidents'] as const;

function validateAnalysis(text: string): void {
  const obj = parseJsonLoose(text) as Record<string, unknown>;
  for (const key of REQUIRED_STRING_FIELDS) {
    const value = obj[key];
    if (typeof value !== 'string' || !value.trim()) {
      throw new Error(`analysis JSON is missing "${key}"`);
    }
  }
  for (const key of REQUIRED_LIST_FIELDS) {
    if (!Array.isArray(obj[key])) throw new Error(`analysis JSON is missing list "${key}"`);
  }

  const files = obj.files;
  const hasLegacyFiles =
    typeof obj.targetFile === 'string' &&
    typeof obj.originalCode === 'string' &&
    typeof obj.patchedCode === 'string';
  if (!Array.isArray(files) || files.length === 0) {
    if (!hasLegacyFiles) throw new Error('analysis JSON is missing the patch file list');
    return;
  }
  if (files.length > MAX_PATCH_FILES) {
    throw new Error(`analysis JSON lists more than ${MAX_PATCH_FILES} files`);
  }
  files.forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') {
      throw new Error(`analysis file ${index + 1} is not an object`);
    }
    const file = entry as Record<string, unknown>;
    for (const key of ['path', 'originalCode', 'patchedCode'] as const) {
      if (typeof file[key] !== 'string' || !file[key]) {
        throw new Error(`analysis file ${index + 1} is missing "${key}"`);
      }
    }
  });

  if (typeof obj.language !== 'string' || !SANDBOX_LANGUAGES.includes(obj.language as SandboxLanguage)) {
    throw new Error(
      `analysis JSON language must be one of ${SANDBOX_LANGUAGES.join(', ')}`
    );
  }
  if (obj.regressionTestCode !== undefined && typeof obj.regressionTestCode !== 'string') {
    throw new Error('analysis JSON regressionTestCode must be a string');
  }
}

function geminiProvider(
  name: string,
  apiKey: string,
  model: string,
  useThinking: boolean
): LlmProvider {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
  return {
    name,
    retries: 2,
    async generate(req) {
      const config: GenerateContentConfig = {};
      if (useThinking) {
        config.thinkingConfig = {
          thinkingLevel: req.thinking === 'high' ? ThinkingLevel.HIGH : ThinkingLevel.MEDIUM,
        };
      }
      if (req.json) {
        config.responseMimeType = 'application/json';
        config.responseSchema = req.json.geminiSchema;
      }
      if (req.system) config.systemInstruction = req.system;
      const response = await ai.models.generateContent({ model, contents: req.prompt, config });
      return response.text || '';
    },
  };
}

function openAiCompatProvider(
  name: string,
  baseUrl: string,
  apiKey: string | undefined,
  model: string,
  timeoutMs: number
): LlmProvider {
  return {
    name,
    retries: 2,
    async generate(req) {
      const userContent = req.json
        ? `${req.prompt}\n\nRespond with ONE JSON object only (no markdown fences, no commentary) that matches this JSON Schema exactly:\n${toJsonSchemaText(req.json.geminiSchema)}`
        : req.prompt;
      const messages: Array<{ role: string; content: string }> = [];
      if (req.system) messages.push({ role: 'system', content: req.system });
      messages.push({ role: 'user', content: userContent });

      const post = (useJsonMode: boolean) =>
        fetch(`${baseUrl.replace(/\/+$/, '')}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
          },
          body: JSON.stringify({
            model,
            messages,
            temperature: 0.2,
            // gpt-oss reasons before answering; "low" keeps latency down on Groq.
            ...(model.includes('gpt-oss') ? { reasoning_effort: 'low' } : {}),
            ...(useJsonMode ? { response_format: { type: 'json_object' } } : {}),
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });

      let response = await post(Boolean(req.json));
      // Some providers (Groq) reject the request when their strict JSON check fails.
      // The schema is already in the prompt and parseJsonLoose is tolerant, so retry without JSON mode.
      if (req.json && response.status === 400) {
        const peek = await response.text();
        if (peek.includes('json_validate_failed') || peek.includes('Failed to generate JSON')) {
          console.warn(`${name}: strict JSON mode failed, retrying without response_format`);
          response = await post(false);
        } else {
          const error = new Error(`${name} HTTP 400: ${peek.slice(0, 300)}`) as Error & { status?: number };
          error.status = 400;
          throw error;
        }
      }
      if (!response.ok) {
        const body = (await response.text()).slice(0, 300);
        const error = new Error(`${name} HTTP ${response.status}: ${body}`) as Error & {
          status?: number;
        };
        error.status = response.status;
        throw error;
      }
      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      return data.choices?.[0]?.message?.content || '';
    },
  };
}

// Order tried: Gemini key 1, 2, 3 -> Gemini fallback model -> ALT (Groq etc.) -> local Ollama.
function buildProviders(): LlmProvider[] {
  const providers: LlmProvider[] = [];
  const geminiKeys = [
    envValue('GEMINI_API_KEY'),
    envValue('GEMINI_API_KEY_2'),
    envValue('GEMINI_API_KEY_3'),
  ].filter((key): key is string => Boolean(key));

  geminiKeys.forEach((key, index) => {
    providers.push(geminiProvider(`gemini (key ${index + 1})`, key, MODEL_ID, true));
  });

  const geminiFallbackModel = envValue('GEMINI_FALLBACK_MODEL');
  if (geminiFallbackModel && geminiKeys[0]) {
    providers.push(
      geminiProvider(`gemini ${geminiFallbackModel}`, geminiKeys[0], geminiFallbackModel, false)
    );
  }

  const altBaseUrl = envValue('ALT_API_BASE_URL');
  const altModel = envValue('ALT_MODEL');
  if (altBaseUrl && altModel) {
    providers.push(
      openAiCompatProvider(
        `alt ${altModel}`,
        altBaseUrl,
        envValue('ALT_API_KEY'),
        altModel,
        Number(process.env.ALT_TIMEOUT_MS || 90000)
      )
    );
  }

  const ollamaModel = envValue('OLLAMA_MODEL');
  if (ollamaModel) {
    providers.push(
      openAiCompatProvider(
        `ollama ${ollamaModel}`,
        envValue('OLLAMA_BASE_URL') || 'http://localhost:11434/v1',
        undefined,
        ollamaModel,
        Number(process.env.OLLAMA_TIMEOUT_MS || 300000)
      )
    );
  }

  if (providers.length === 0) {
    throw new Error(
      'GEMINI_API_KEY is not configured. Add GEMINI_API_KEY to the .env file (or configure a fallback provider).'
    );
  }
  // With somewhere else to go, give up on a busy provider sooner.
  providers[0].retries = providers.length > 1 ? 1 : 3;
  return providers;
}

async function withRetry<T>(fn: () => Promise<T>, attempts: number, label: string): Promise<T> {
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const e = err as { status?: number; message?: string };
      const msg = e.message || '';
      const transient =
        e.status === 500 ||
        e.status === 502 ||
        e.status === 503 ||
        e.status === 504 ||
        msg.includes('UNAVAILABLE') ||
        msg.includes('high demand');
      if (!transient || i === attempts - 1) throw err;
      const waitMs = 2000 * 2 ** i; // 2s, 4s, 8s
      console.warn(`${label} busy (attempt ${i + 1}/${attempts}); retrying in ${waitMs}ms`);
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
  throw lastErr;
}

const COOLDOWN_MS = 60_000;
const cooldownUntil = new Map<string, number>();

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); }
    );
  });
}

async function generateWithFallback(
  req: LlmRequest,
  providers: LlmProvider[]
): Promise<{ text: string; provider: string }> {
  const attempts: string[] = [];
  let firstError: unknown;
  for (const provider of providers) {
    // Skip a provider that failed within the last minute, unless it is the last resort.
    if (
      (cooldownUntil.get(provider.name) ?? 0) > Date.now() &&
      provider !== providers[providers.length - 1]
    ) {
      attempts.push(`${provider.name}: skipped (recent failure)`);
      continue;
    }
    try {
      const text = await withRetry(
        async () => {
          const timeoutMs = provider.name.startsWith('ollama')
            ? Number(process.env.OLLAMA_TIMEOUT_MS || 300000)
            : 60_000;
          const out = (await withTimeout(provider.generate(req), timeoutMs, provider.name)).trim();
          if (!out) throw new Error('empty response');
          return out;
        },
        provider.retries,
        provider.name
      );
      req.json?.validate(text);
      if (attempts.length > 0) console.warn(`Answered by fallback provider: ${provider.name}`);
      return { text, provider: provider.name };
    } catch (err) {
      if (firstError === undefined) firstError = err;
      cooldownUntil.set(provider.name, Date.now() + COOLDOWN_MS);
      const msg = err instanceof Error ? err.message : String(err);
      attempts.push(`${provider.name}: ${msg.replace(/\s+/g, ' ').slice(0, 160)}`);
      console.warn(`Provider "${provider.name}" failed: ${msg.replace(/\s+/g, ' ').slice(0, 200)}`);
    }
  }
  if (providers.length === 1) throw firstError;
  throw new AllProvidersFailedError(attempts);
}

interface AnalysisPayload {
  summary: string;
  severityAssessment: string;
  rootCauseTitle: string;
  confidenceRationale: string;
  causalChain: Array<{
    stepNumber: number;
    timestampOrOffset: string;
    component: string;
    observation: string;
    evidenceRef: string;
  }>;
  evidenceCitations: Array<{
    fileName: string;
    lineRange: string;
    excerpt: string;
    significance: string;
  }>;
  matchedPastIncidents: Array<{
    incidentId: string;
    similarityNote: string;
    appliedLesson: string;
  }>;
  language: SandboxLanguage;
  files: Array<{ path: string; originalCode: string; patchedCode: string }>;
  // Legacy single-file fields, still accepted from older providers or fixtures.
  targetFile?: string;
  originalCode?: string;
  patchedCode?: string;
  rollbackPlan: string;
  reproductionTestCode: string;
  regressionTestCode?: string;
  postmortemDraft: string;
}

const ANALYSIS_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    summary: { type: Type.STRING },
    severityAssessment: { type: Type.STRING },
    rootCauseTitle: { type: Type.STRING },
    confidenceRationale: { type: Type.STRING },
    causalChain: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          stepNumber: { type: Type.INTEGER },
          timestampOrOffset: { type: Type.STRING },
          component: { type: Type.STRING },
          observation: { type: Type.STRING },
          evidenceRef: { type: Type.STRING },
        },
        required: [
          'stepNumber',
          'timestampOrOffset',
          'component',
          'observation',
          'evidenceRef',
        ],
      },
    },
    evidenceCitations: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          fileName: { type: Type.STRING },
          lineRange: { type: Type.STRING },
          excerpt: { type: Type.STRING },
          significance: { type: Type.STRING },
        },
        required: ['fileName', 'lineRange', 'excerpt', 'significance'],
      },
    },
    matchedPastIncidents: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          incidentId: { type: Type.STRING },
          similarityNote: { type: Type.STRING },
          appliedLesson: { type: Type.STRING },
        },
        required: ['incidentId', 'similarityNote', 'appliedLesson'],
      },
    },
    language: { type: Type.STRING },
    files: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          path: { type: Type.STRING },
          originalCode: { type: Type.STRING },
          patchedCode: { type: Type.STRING },
        },
        required: ['path', 'originalCode', 'patchedCode'],
      },
    },
    rollbackPlan: { type: Type.STRING },
    reproductionTestCode: { type: Type.STRING },
    regressionTestCode: { type: Type.STRING },
    postmortemDraft: { type: Type.STRING },
  },
  required: [
    'summary',
    'severityAssessment',
    'rootCauseTitle',
    'confidenceRationale',
    'causalChain',
    'evidenceCitations',
    'matchedPastIncidents',
    'language',
    'files',
    'rollbackPlan',
    'reproductionTestCode',
    'postmortemDraft',
  ],
};

function extractApiErrorMessage(err: unknown): { status: number; message: string } {
  if (err instanceof AllProvidersFailedError) {
    return {
      status: 503,
      message: `${err.message}. Wait a minute and click Re-run Investigation, or check your fallback settings in .env.`,
    };
  }
  if (err && typeof err === 'object') {
    const anyErr = err as { status?: number; message?: string };
    const msg = anyErr.message || 'Unknown server error';
    if (anyErr.status === 503 || msg.includes('UNAVAILABLE') || msg.includes('high demand')) {
      return {
        status: 503,
        message:
          'Gemini is under heavy demand right now (tried several times). Wait a minute and click Re-run Investigation.',
      };
    }
    if (msg.includes('GEMINI_API_KEY')) {
      return { status: 400, message: msg };
    }
    if (msg.includes('RESOURCE_EXHAUSTED') || anyErr.status === 429) {
      return {
        status: 429,
        message: 'Gemini API quota exceeded. Check your API tier or retry shortly.',
      };
    }
    if (msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID')) {
      return {
        status: 403,
        message: 'Invalid or unauthorized GEMINI_API_KEY. Verify it in Settings > Secrets.',
      };
    }
    return { status: anyErr.status || 500, message: msg };
  }
  return { status: 500, message: String(err) };
}

function formatArtifactsForPrompt(artifacts: IncomingArtifact[]): string {
  return artifacts
    .map((art) => {
      const lines = art.content.split(/\r?\n/);
      const numbered = lines
        .slice(0, 350)
        .map((line, idx) => `${String(idx + 1).padStart(3, ' ')} | ${line}`)
        .join('\n');
      const truncatedNote =
        lines.length > 350 ? `\n... [truncated ${lines.length - 350} additional lines]` : '';
      return `=== ARTIFACT: ${art.name} (category=${art.category}, lines=${lines.length}) ===\n${numbered}${truncatedNote}`;
    })
    .join('\n\n');
}

const LANGUAGE_BY_EXTENSION: Record<string, SandboxLanguage> = {
  ts: 'typescript',
  tsx: 'typescript',
  js: 'typescript',
  jsx: 'typescript',
  mjs: 'typescript',
  cjs: 'typescript',
  py: 'python',
  go: 'go',
  java: 'java',
};

function inferLanguage(filePath: string): SandboxLanguage | null {
  const extension = filePath.split('.').pop()?.toLowerCase() ?? '';
  return LANGUAGE_BY_EXTENSION[extension] ?? null;
}

/** Reject absolute paths and traversal before anything is written to disk. */
function safeRelativePath(raw: string): string | null {
  const value = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  if (
    !value ||
    value.length > MAX_PATH_LENGTH ||
    value.startsWith('/') ||
    value.includes(':') ||
    value.includes('\0')
  ) {
    return null;
  }
  const segments = value.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    return null;
  }
  return value;
}

/** Legacy analyses imported './subject.mjs'; map it to the real target path. */
function normalizeTestImports(testCode: string, targetFile: string): string {
  if (!targetFile) return testCode;
  const relative = `./${targetFile.replace(/\\/g, '/').replace(/^\.\//, '')}`;
  return testCode.replace(
    /(['"])\.\/subject(?:\.mjs|\.ts|\.js)?\1/g,
    `'${relative}'`
  );
}

const CHILD_ENV_ALLOWLIST = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP'] as const;

/** Sandboxed code must never see provider keys or other server secrets. */
function sandboxEnv(
  tmpDir: string,
  extra: NodeJS.ProcessEnv = {}
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: 'production',
    HOME: tmpDir,
    TMPDIR: tmpDir,
    TMP: tmpDir,
    TEMP: tmpDir,
  };
  for (const key of CHILD_ENV_ALLOWLIST) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  return { ...env, ...extra };
}

/**
 * Best-effort network/process guard for JS runtimes. Node's permission model
 * already blocks filesystem writes and child processes where available; this
 * also blocks sockets, HTTP clients and worker threads for the common cases.
 */
const SANDBOX_NETWORK_GUARD = `
(() => {
  const deny = (api) => { throw new Error('Sandbox access is blocked: ' + api); };
  try { globalThis.fetch = () => Promise.reject(new Error('Sandbox network access is blocked (fetch).')); } catch {}
  try { globalThis.WebSocket = class { constructor() { deny('WebSocket'); } }; } catch {}
  try { globalThis.EventSource = class { constructor() { deny('EventSource'); } }; } catch {}
  const getBuiltin = typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule.bind(process) : null;
  if (getBuiltin) {
    try {
      const net = getBuiltin('node:net');
      if (net) {
        net.connect = () => deny('net.connect');
        net.createConnection = () => deny('net.createConnection');
        net.createServer = () => deny('net.createServer');
        net.Socket.prototype.connect = () => deny('net.Socket.connect');
        net.Server.prototype.listen = () => deny('net.Server.listen');
      }
    } catch {}
    try {
      const tls = getBuiltin('node:tls');
      if (tls) tls.connect = () => deny('tls.connect');
    } catch {}
    try {
      const http = getBuiltin('node:http');
      if (http) {
        http.request = () => deny('http.request');
        http.get = () => deny('http.get');
      }
    } catch {}
    try {
      const https = getBuiltin('node:https');
      if (https) {
        https.request = () => deny('https.request');
        https.get = () => deny('https.get');
      }
    } catch {}
    try {
      const dgram = getBuiltin('node:dgram');
      if (dgram) dgram.createSocket = () => deny('dgram.createSocket');
    } catch {}
    try {
      const dns = getBuiltin('node:dns');
      if (dns) {
        for (const name of ['lookup', 'resolve', 'resolve4', 'resolve6']) {
          if (typeof dns[name] === 'function') dns[name] = () => deny('dns.' + name);
        }
        if (dns.promises) {
          for (const name of ['lookup', 'resolve', 'resolve4', 'resolve6']) {
            if (typeof dns.promises[name] === 'function') {
              dns.promises[name] = () => deny('dns.promises.' + name);
            }
          }
        }
      }
    } catch {}
    try {
      const childProcess = getBuiltin('node:child_process');
      if (childProcess) {
        for (const name of ['exec', 'execFile', 'fork', 'spawn', 'execSync', 'execFileSync', 'spawnSync']) {
          if (typeof childProcess[name] === 'function') {
            childProcess[name] = () => deny('child_process.' + name);
          }
        }
      }
    } catch {}
    try {
      const workerThreads = getBuiltin('node:worker_threads');
      if (workerThreads) {
        workerThreads.Worker = class { constructor() { deny('Worker'); } };
      }
    } catch {}
  }
  try {
    const originalBinding = process.binding.bind(process);
    process.binding = (name) => {
      if (/tcp|udp|pipe|dns|tls|ssl|fs/i.test(String(name))) {
        deny('process.binding:' + name);
      }
      return originalBinding(name);
    };
  } catch {}
})();
`;

/** Python gets the same policy through sitecustomize, loaded from PYTHONPATH. */
const PYTHON_SANDBOX_GUARD = `
import builtins
import os

_ROOT = os.path.realpath(os.environ.get("TRACELINE_SANDBOX_ROOT", ""))

def _deny(*args, **kwargs):
    raise RuntimeError("Sandbox access is blocked")

try:
    import socket
    socket.socket.connect = _deny
    socket.socket.connect_ex = _deny
    socket.create_connection = _deny
    socket.getaddrinfo = _deny
except Exception:
    pass

try:
    import ssl
    ssl.SSLSocket.connect = _deny
except Exception:
    pass

try:
    import http.client
    http.client.HTTPConnection.connect = _deny
    http.client.HTTPSConnection.connect = _deny
except Exception:
    pass

try:
    import urllib.request
    urllib.request.urlopen = _deny
except Exception:
    pass

try:
    import subprocess
    subprocess.Popen = _deny
    subprocess.run = _deny
    subprocess.call = _deny
    subprocess.check_call = _deny
    subprocess.check_output = _deny
except Exception:
    pass

for _name in ("system", "popen", "fork", "execv", "execve", "execvp", "execvpe",
              "spawnv", "spawnve", "spawnvp", "spawnvpe"):
    if hasattr(os, _name):
        setattr(os, _name, _deny)

_real_open = builtins.open
_real_os_open = os.open

def _inside_root(path):
    try:
        resolved = os.path.realpath(os.fspath(path))
    except Exception:
        return False
    if not _ROOT:
        return True
    return resolved == _ROOT or resolved.startswith(_ROOT + os.sep)

def _safe_open(file, mode="r", *args, **kwargs):
    if not _inside_root(file):
        raise PermissionError("Sandbox filesystem reads are restricted to the workspace")
    if any(flag in mode for flag in ("w", "a", "x", "+")):
        raise PermissionError("Sandbox filesystem writes are blocked")
    return _real_open(file, mode, *args, **kwargs)

def _safe_os_open(path, flags, *args, **kwargs):
    if not _inside_root(path):
        raise PermissionError("Sandbox filesystem reads are restricted to the workspace")
    write_flags = os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_APPEND | os.O_TRUNC
    if flags & write_flags:
        raise PermissionError("Sandbox filesystem writes are blocked")
    return _real_os_open(path, flags, *args, **kwargs)

builtins.open = _safe_open
os.open = _safe_os_open
`;

interface SandboxRunResult {
  status: 'passed' | 'failed' | 'errored';
  exitCode: number | null;
  durationMs: number;
  stdout: string;
  stderr: string;
}

function runCommand(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number }
): Promise<SandboxRunResult> {
  const start = Date.now();
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        cwd: options.cwd,
        env: options.env,
        timeout: options.timeoutMs,
        maxBuffer: 512 * 1024,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const err = error as
          | (Error & { code?: number | string | null; killed?: boolean })
          | null;
        const exitCode =
          err === null ? 0 : typeof err.code === 'number' ? err.code : null;
        const killed = Boolean(err?.killed);
        const out = String(stdout || '').trim();
        const outErr = String(stderr || '').trim();
        resolve({
          status:
            killed || exitCode === null
              ? 'errored'
              : exitCode === 0
                ? 'passed'
                : 'failed',
          exitCode: killed ? null : exitCode,
          durationMs: Date.now() - start,
          stdout: out,
          stderr: outErr || (err?.message || ''),
        });
      }
    );
  });
}

function writeSandboxFiles(
  tmpDir: string,
  files: Array<{ path: string; code: string }>
): void {
  for (const file of files) {
    const destination = path.join(tmpDir, file.path);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, file.code, 'utf8');
  }
}

let nodePermissionFlags: string[] | null = null;

function nodePermissionArgs(tmpDir: string): string[] {
  if (nodePermissionFlags === null) {
    const flags = process.allowedNodeEnvironmentFlags;
    nodePermissionFlags = flags.has('--permission')
      ? ['--permission']
      : flags.has('--experimental-permission')
        ? ['--experimental-permission']
        : [];
  }
  return nodePermissionFlags.length > 0
    ? [...nodePermissionFlags, `--allow-fs-read=${tmpDir}`]
    : [];
}

function formatEsbuildError(error: unknown): string {
  const e = error as {
    errors?: Array<{
      text?: string;
      location?: { file?: string; line?: number } | null;
    }>;
    message?: string;
  };
  if (Array.isArray(e.errors) && e.errors.length > 0) {
    return e.errors
      .map((item) => {
        const location = item.location?.file
          ? `${item.location.file}${item.location.line ? `:${item.location.line}` : ''}: `
          : '';
        return `${location}${item.text || 'build error'}`;
      })
      .join('\n');
  }
  return e.message || String(error);
}

async function runTypeScriptSandbox(
  tmpDir: string,
  files: Array<{ path: string; code: string }>,
  testCode: string,
  testName: 'repro' | 'regression'
): Promise<SandboxRunResult> {
  const entry = path.join(tmpDir, `${testName}.test.ts`);
  const outfile = path.join(tmpDir, `${testName}.test.mjs`);
  const start = Date.now();
  fs.writeFileSync(entry, normalizeTestImports(testCode, files[0].path), 'utf8');

  try {
    await esbuild.build({
      absWorkingDir: tmpDir,
      entryPoints: [entry],
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22',
      outfile,
      logLevel: 'silent',
      banner: { js: SANDBOX_NETWORK_GUARD },
    });
  } catch (error) {
    return {
      status: 'errored',
      exitCode: 1,
      durationMs: Date.now() - start,
      stdout: '',
      stderr: `TypeScript build failed:\n${formatEsbuildError(error)}`,
    };
  }

  return runCommand(
    process.execPath,
    [...nodePermissionArgs(tmpDir), '--max-old-space-size=256', outfile],
    { cwd: tmpDir, env: sandboxEnv(tmpDir), timeoutMs: 8000 }
  );
}

let pythonCommandPromise: Promise<string | null> | null = null;

function findPythonCommand(): Promise<string | null> {
  if (pythonCommandPromise === null) {
    pythonCommandPromise = (async () => {
      for (const command of ['python', 'python3']) {
        try {
          await execFileAsync(command, ['--version'], {
            timeout: 2000,
            windowsHide: true,
          });
          return command;
        } catch {
          // Try the next executable name.
        }
      }
      return null;
    })();
  }
  return pythonCommandPromise;
}

async function runPythonSandbox(
  tmpDir: string,
  files: Array<{ path: string; code: string }>,
  testCode: string,
  testName: 'repro' | 'regression'
): Promise<SandboxRunResult> {
  const testFile = `${testName}_test.py`;
  fs.writeFileSync(path.join(tmpDir, 'sitecustomize.py'), PYTHON_SANDBOX_GUARD, 'utf8');
  fs.writeFileSync(path.join(tmpDir, testFile), testCode, 'utf8');

  const python = await findPythonCommand();
  if (!python) {
    return {
      status: 'errored',
      exitCode: null,
      durationMs: 0,
      stdout: '',
      stderr:
        'Python 3 is not installed on this machine. Install Python 3 to verify Python patches.',
    };
  }

  const result = await runCommand(python, ['-B', testFile], {
    cwd: tmpDir,
    env: sandboxEnv(tmpDir, {
      PYTHONPATH: tmpDir,
      PYTHONIOENCODING: 'utf-8',
      PYTHONDONTWRITEBYTECODE: '1',
      TRACELINE_SANDBOX_ROOT: tmpDir,
    }),
    timeoutMs: 8000,
  });

  if (
    result.status !== 'passed' &&
    /SyntaxError|IndentationError|ModuleNotFoundError|ImportError/.test(result.stderr)
  ) {
    return { ...result, status: 'errored' };
  }
  return result;
}

async function runGoSandbox(
  tmpDir: string,
  files: Array<{ path: string; code: string }>,
  testCode: string,
  testName: 'repro' | 'regression'
): Promise<SandboxRunResult> {
  const primary = files[0];
  const primarySource = primary.code;
  const packageName =
    primarySource.match(/^\s*package\s+([A-Za-z_]\w*)/m)?.[1] ?? 'main';
  const testPath = path.join(
    tmpDir,
    path.dirname(primary.path),
    `${testName}_test.go`
  );
  fs.mkdirSync(path.dirname(testPath), { recursive: true });
  fs.writeFileSync(
    testPath,
    testCode.replace(/^\s*package\s+[A-Za-z_]\w*/m, `package ${packageName}`),
    'utf8'
  );
  fs.writeFileSync(
    path.join(tmpDir, 'go.mod'),
    'module sandbox\n\ngo 1.22\n',
    'utf8'
  );

  const result = await runCommand('go', ['test', '-count=1', './...'], {
    cwd: tmpDir,
    env: sandboxEnv(tmpDir, {
      GO111MODULE: 'on',
      GOPROXY: 'off',
      GOTOOLCHAIN: 'local',
      CGO_ENABLED: '0',
      GOMEMLIMIT: '256MiB',
      GOCACHE: path.join(tmpDir, '.gocache'),
      GOPATH: path.join(tmpDir, '.gopath'),
      GOMODCACHE: path.join(tmpDir, '.gomodcache'),
      TRACELINE_SANDBOX_ROOT: tmpDir,
    }),
    timeoutMs: 30000,
  });

  if (result.status === 'errored' && /ENOENT|not found/i.test(result.stderr)) {
    return {
      ...result,
      stderr:
        'Go is not installed on this machine. Install Go 1.22+ to verify Go patches.',
    };
  }
  if (
    result.status !== 'passed' &&
    /build failed|cannot find package|no Go files|undefined:/i.test(
      `${result.stdout}\n${result.stderr}`
    )
  ) {
    return { ...result, status: 'errored' };
  }
  return result;
}

async function runJavaSandbox(
  tmpDir: string,
  files: Array<{ path: string; code: string }>,
  testCode: string,
  testName: 'repro' | 'regression'
): Promise<SandboxRunResult> {
  const classMatch = testCode.match(
    /public\s+(?:final\s+)?class\s+([A-Za-z_$][\w$]*)/
  );
  const testClass =
    classMatch?.[1] ?? (testName === 'repro' ? 'ReproTest' : 'RegressionTest');
  const testPath = path.join(
    tmpDir,
    path.dirname(files[0].path),
    `${testClass}.java`
  );
  fs.mkdirSync(path.dirname(testPath), { recursive: true });
  fs.writeFileSync(testPath, testCode, 'utf8');

  const classesDir = path.join(tmpDir, '.classes');
  fs.mkdirSync(classesDir, { recursive: true });
  const sources = files.map((file) => path.join(tmpDir, file.path));
  sources.push(testPath);

  const compile = await runCommand(
    'javac',
    ['-J-Xmx256m', '-encoding', 'UTF-8', '-d', classesDir, ...sources],
    { cwd: tmpDir, env: sandboxEnv(tmpDir), timeoutMs: 20000 }
  );
  if (compile.status !== 'passed') {
    if (/ENOENT|not found/i.test(compile.stderr)) {
      return {
        ...compile,
        stderr:
          'Java JDK is not installed on this machine. Install JDK 17+ (javac and java) to verify Java patches.',
      };
    }
    return {
      ...compile,
      status: 'errored',
      stderr: `Java compilation failed:\n${[compile.stdout, compile.stderr]
        .filter(Boolean)
        .join('\n')}`,
    };
  }

  const packageName = testCode.match(
    /^\s*package\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)\s*;/m
  )?.[1];
  const mainClass = packageName ? `${packageName}.${testClass}` : testClass;
  return runCommand('java', ['-Xmx256m', '-cp', classesDir, mainClass], {
    cwd: tmpDir,
    env: sandboxEnv(tmpDir),
    timeoutMs: 20000,
  });
}

async function runSandboxAttempt(
  language: SandboxLanguage,
  files: Array<{ path: string; code: string }>,
  testSource: string,
  testKind: 'repro' | 'regression'
): Promise<SandboxRunResult> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'traceline-verify-'));
  const start = Date.now();
  try {
    writeSandboxFiles(tmpDir, files);
    if (language === 'typescript') {
      return await runTypeScriptSandbox(tmpDir, files, testSource, testKind);
    }
    if (language === 'python') {
      return await runPythonSandbox(tmpDir, files, testSource, testKind);
    }
    if (language === 'go') {
      return await runGoSandbox(tmpDir, files, testSource, testKind);
    }
    return await runJavaSandbox(tmpDir, files, testSource, testKind);
  } catch (error) {
    return {
      status: 'errored',
      exitCode: 1,
      durationMs: Date.now() - start,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

type GitProvider = 'github' | 'gitlab';

interface PullRequestInput {
  provider: GitProvider;
  repository: string;
  baseBranch: string;
  branchName: string;
  title: string;
  body: string;
  files: Array<{ path: string; content: string }>;
}

class IntegrationRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const GITHUB_REPOSITORY_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GITLAB_PROJECT_PATTERN = /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/;
const MAX_INTEGRATION_FILES = 6;
const MAX_INTEGRATION_FILE_BYTES = 512 * 1024;
const MAX_INTEGRATION_TOTAL_BYTES = 1024 * 1024;

/** Git refs reject spaces, control characters, .. and a few punctuation marks. */
function isSafeBranchName(value: string): boolean {
  if (!value || value.length > 120) return false;
  if (/[\s~^:?*[\\]/.test(value)) return false;
  if (
    value.includes('..') ||
    value.includes('//') ||
    value.startsWith('/') ||
    value.endsWith('/') ||
    value.endsWith('.')
  ) {
    return false;
  }
  return value
    .split('/')
    .every(
      (part) =>
        part.length > 0 &&
        part !== '.' &&
        part !== '..' &&
        !part.startsWith('.') &&
        !part.endsWith('.lock')
    );
}

function normalizePullRequestInput(raw: unknown): PullRequestInput {
  if (!raw || typeof raw !== 'object') {
    throw new IntegrationRequestError(400, 'A pull request payload is required.');
  }
  const input = raw as Record<string, unknown>;
  if (input.provider !== 'github' && input.provider !== 'gitlab') {
    throw new IntegrationRequestError(400, 'provider must be github or gitlab.');
  }
  const provider = input.provider;
  const repository =
    typeof input.repository === 'string' ? input.repository.trim() : '';
  const repositoryPattern =
    provider === 'github' ? GITHUB_REPOSITORY_PATTERN : GITLAB_PROJECT_PATTERN;
  if (!repositoryPattern.test(repository)) {
    throw new IntegrationRequestError(
      400,
      provider === 'github'
        ? 'repository must look like owner/repository.'
        : 'repository must be a GitLab project path or numeric project id.'
    );
  }

  const branchName =
    typeof input.branchName === 'string' ? input.branchName.trim() : '';
  if (!isSafeBranchName(branchName)) {
    throw new IntegrationRequestError(400, 'branchName is not a valid Git branch name.');
  }
  const baseBranch =
    typeof input.baseBranch === 'string' && input.baseBranch.trim()
      ? input.baseBranch.trim()
      : 'main';
  if (!isSafeBranchName(baseBranch)) {
    throw new IntegrationRequestError(400, 'baseBranch is not a valid Git branch name.');
  }

  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title || title.length > 200) {
    throw new IntegrationRequestError(
      400,
      'title is required and must be at most 200 characters.'
    );
  }
  const body = typeof input.body === 'string' ? input.body : '';
  if (body.length > 20_000) {
    throw new IntegrationRequestError(400, 'body is too long (max 20,000 characters).');
  }

  const rawFiles = Array.isArray(input.files) ? input.files : [];
  if (rawFiles.length > MAX_INTEGRATION_FILES) {
    throw new IntegrationRequestError(
      400,
      `files must contain at most ${MAX_INTEGRATION_FILES} entries.`
    );
  }

  const files: Array<{ path: string; content: string }> = [];
  let totalBytes = 0;
  for (const entry of rawFiles) {
    if (!entry || typeof entry !== 'object') {
      throw new IntegrationRequestError(400, 'Every file must be an object.');
    }
    const file = entry as Record<string, unknown>;
    const pathValue =
      typeof file.path === 'string' ? safeRelativePath(file.path) : null;
    if (!pathValue) {
      throw new IntegrationRequestError(
        400,
        'Every file path must be relative and inside the repository.'
      );
    }
    if (typeof file.content !== 'string') {
      throw new IntegrationRequestError(
        400,
        `content must be a string for ${pathValue}.`
      );
    }
    const bytes = Buffer.byteLength(file.content);
    if (bytes > MAX_INTEGRATION_FILE_BYTES) {
      throw new IntegrationRequestError(
        413,
        `Each file must be at most ${MAX_INTEGRATION_FILE_BYTES} bytes.`
      );
    }
    totalBytes += bytes;
    files.push({ path: pathValue, content: file.content });
  }
  if (totalBytes > MAX_INTEGRATION_TOTAL_BYTES) {
    throw new IntegrationRequestError(
      413,
      `The commit must be at most ${MAX_INTEGRATION_TOTAL_BYTES} bytes.`
    );
  }

  return {
    provider,
    repository,
    baseBranch,
    branchName,
    title,
    body,
    files,
  };
}

interface GitHubRefResponse {
  object: { sha: string };
}

interface GitHubCommitResponse {
  tree: { sha: string };
}

interface GitHubBlobResponse {
  sha: string;
}

interface GitHubPullResponse {
  html_url: string;
}

interface GitHubTreeResponse {
  sha: string;
}

interface GitHubCommitCreateResponse {
  sha: string;
}

async function githubApi<T>(
  pathname: string,
  token: string,
  init?: { method?: string; body?: string }
): Promise<T> {
  const response = await fetch(`https://api.github.com${pathname}`, {
    method: init?.method ?? 'GET',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'traceline',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init?.body,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!response.ok) {
    const message =
      data && typeof data === 'object' && 'message' in data
        ? String((data as { message?: unknown }).message)
        : text.slice(0, 300);
    throw new IntegrationRequestError(
      502,
      `GitHub API ${response.status}: ${message || 'request failed'}`
    );
  }
  return data as T;
}

function encodeRepoPath(repository: string): string {
  return repository.split('/').map(encodeURIComponent).join('/');
}

function encodeRefPath(branch: string): string {
  return branch.split('/').map(encodeURIComponent).join('/');
}

async function createGitHubPullRequest(
  input: PullRequestInput,
  token: string
): Promise<string> {
  const repo = encodeRepoPath(input.repository);
  const base = input.baseBranch;
  const baseRef = await githubApi<GitHubRefResponse>(
    `/repos/${repo}/git/ref/heads/${encodeRefPath(base)}`,
    token
  );
  const baseCommit = await githubApi<GitHubCommitResponse>(
    `/repos/${repo}/git/commits/${baseRef.object.sha}`,
    token
  );

  const treeEntries: Array<{
    path: string;
    mode: string;
    type: string;
    sha: string;
  }> = [];
  for (const file of input.files) {
    const blob = await githubApi<GitHubBlobResponse>(
      `/repos/${repo}/git/blobs`,
      token,
      {
        method: 'POST',
        body: JSON.stringify({ content: file.content, encoding: 'utf-8' }),
      }
    );
    treeEntries.push({
      path: file.path,
      mode: '100644',
      type: 'blob',
      sha: blob.sha,
    });
  }

  const tree = await githubApi<GitHubTreeResponse>(
    `/repos/${repo}/git/trees`,
    token,
    {
      method: 'POST',
      body: JSON.stringify({ base_tree: baseCommit.tree.sha, tree: treeEntries }),
    }
  );
  const commit = await githubApi<GitHubCommitCreateResponse>(
    `/repos/${repo}/git/commits`,
    token,
    {
      method: 'POST',
      body: JSON.stringify({
        message: input.title,
        tree: tree.sha,
        parents: [baseRef.object.sha],
      }),
    }
  );

  try {
    await githubApi(`/repos/${repo}/git/refs`, token, {
      method: 'POST',
      body: JSON.stringify({
        ref: `refs/heads/${input.branchName}`,
        sha: commit.sha,
      }),
    });
  } catch (error) {
    if (
      error instanceof IntegrationRequestError &&
      /already exists/i.test(error.message)
    ) {
      throw new IntegrationRequestError(
        409,
        `Branch ${input.branchName} already exists. Choose a new branch name.`
      );
    }
    throw error;
  }

  const pull = await githubApi<GitHubPullResponse>(
    `/repos/${repo}/pulls`,
    token,
    {
      method: 'POST',
      body: JSON.stringify({
        title: input.title,
        head: input.branchName,
        base,
        body: input.body,
      }),
    }
  );
  return pull.html_url;
}

async function gitlabApi<T>(
  pathname: string,
  token: string,
  init?: { method?: string; body?: string }
): Promise<T> {
  const baseUrl = (envValue('GITLAB_BASE_URL') || 'https://gitlab.com/api/v4').replace(
    /\/+$/,
    ''
  );
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: init?.method ?? 'GET',
    headers: {
      Accept: 'application/json',
      'PRIVATE-TOKEN': token,
      'User-Agent': 'traceline',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: init?.body,
    signal: AbortSignal.timeout(20_000),
  });
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = text;
    }
  }
  if (!response.ok) {
    const message =
      data && typeof data === 'object' && 'message' in data
        ? String((data as { message?: unknown }).message)
        : text.slice(0, 300);
    throw new IntegrationRequestError(
      502,
      `GitLab API ${response.status}: ${message || 'request failed'}`
    );
  }
  return data as T;
}

async function createGitLabPullRequest(
  input: PullRequestInput,
  token: string
): Promise<string> {
  const project = encodeURIComponent(input.repository);
  const fileExists = async (filePath: string): Promise<boolean> => {
    try {
      await gitlabApi(
        `/projects/${project}/repository/files/${encodeURIComponent(filePath)}?ref=${encodeURIComponent(input.baseBranch)}`,
        token
      );
      return true;
    } catch (error) {
      if (
        error instanceof IntegrationRequestError &&
        /GitLab API 404/.test(error.message)
      ) {
        return false;
      }
      throw error;
    }
  };

  const actions: Array<{
    action: 'create' | 'update';
    file_path: string;
    content: string;
  }> = [];
  for (const file of input.files) {
    actions.push({
      action: (await fileExists(file.path)) ? 'update' : 'create',
      file_path: file.path,
      content: file.content,
    });
  }

  await gitlabApi(`/projects/${project}/repository/commits`, token, {
    method: 'POST',
    body: JSON.stringify({
      branch: input.branchName,
      start_branch: input.baseBranch,
      commit_message: input.title,
      actions,
    }),
  });

  const mergeRequest = await gitlabApi<{ web_url: string }>(
    `/projects/${project}/merge_requests`,
    token,
    {
      method: 'POST',
      body: JSON.stringify({
        source_branch: input.branchName,
        target_branch: input.baseBranch,
        title: input.title,
        description: input.body,
      }),
    }
  );
  return mergeRequest.web_url;
}

/** Turn a stored incident into the API shape, with ownership and role flags. */
function toIncidentResponse(user: db.UserRecord, row: db.IncidentRow) {
  let bundle: Partial<IncidentBundle> = {};
  try {
    bundle = JSON.parse(row.payload) as IncidentBundle;
  } catch {
    bundle = {};
  }
  return {
    ...bundle,
    id: row.id,
    title: bundle.title || 'Untitled incident',
    service: bundle.service || 'unknown-service',
    severity: bundle.severity ?? 'high',
    createdAt: bundle.createdAt || new Date().toISOString(),
    status: row.status as IncidentBundle['status'],
    artifacts: Array.isArray(bundle.artifacts) ? bundle.artifacts : [],
    chatHistory: Array.isArray(bundle.chatHistory) ? bundle.chatHistory : [],
    verificationHistory: Array.isArray(bundle.verificationHistory)
      ? bundle.verificationHistory
      : [],
    approvedAt: row.approvedAt ?? bundle.approvedAt,
    approvedBy: row.approvedBy ?? undefined,
    ownerId: row.ownerId,
    ownerName: row.ownerName,
    canEdit: row.ownerId === user.id,
    canApprove: user.role === 'manager' && row.ownerId !== user.id,
  };
}

/**
 * Status is derived from the stored proof, never trusted from the browser:
 * only a verified sandbox run can move an incident past patch_ready.
 */
function deriveIncidentStatus(bundle: IncidentBundle, isManager: boolean): string {
  const verified = bundle.verification?.verified === true;
  if (verified) {
    if (!isManager && bundle.status === 'approval_requested') return 'approval_requested';
    return 'verified';
  }
  return bundle.analysis ? 'patch_ready' : 'open';
}

function parseIncidentPayload(raw: unknown): IncidentBundle | null {
  if (!raw || typeof raw !== 'object') return null;
  const incident = raw as Partial<IncidentBundle>;
  if (typeof incident.id !== 'string' || !incident.id.trim()) return null;
  return {
    ...(incident as IncidentBundle),
    id: incident.id.trim(),
    title:
      typeof incident.title === 'string' && incident.title.trim()
        ? incident.title
        : 'Untitled incident',
    service:
      typeof incident.service === 'string' && incident.service.trim()
        ? incident.service
        : 'unknown-service',
    severity: incident.severity ?? 'high',
    status: incident.status ?? 'open',
    createdAt:
      typeof incident.createdAt === 'string' ? incident.createdAt : new Date().toISOString(),
    artifacts: Array.isArray(incident.artifacts) ? incident.artifacts : [],
    chatHistory: Array.isArray(incident.chatHistory) ? incident.chatHistory : [],
    verificationHistory: Array.isArray(incident.verificationHistory)
      ? incident.verificationHistory
      : [],
  };
}

/** The pull request commits the approved patch stored on the server. */
function filesFromIncidentPayload(payload: string): Array<{ path: string; content: string }> {
  let bundle: Partial<IncidentBundle> = {};
  try {
    bundle = JSON.parse(payload) as IncidentBundle;
  } catch {
    return [];
  }
  const analysis = bundle.analysis;
  if (!analysis) return [];
  const candidates =
    Array.isArray(analysis.files) && analysis.files.length > 0
      ? analysis.files.map((file) => ({ path: file.path, content: file.patchedCode }))
      : analysis.targetFile && analysis.patchedCode
        ? [{ path: analysis.targetFile, content: analysis.patchedCode }]
        : [];

  const files: Array<{ path: string; content: string }> = [];
  let totalBytes = 0;
  for (const file of candidates.slice(0, MAX_INTEGRATION_FILES)) {
    const pathValue = safeRelativePath(file.path);
    const bytes = Buffer.byteLength(file.content);
    if (!pathValue || bytes > MAX_INTEGRATION_FILE_BYTES) continue;
    if (totalBytes + bytes > MAX_INTEGRATION_TOTAL_BYTES) break;
    totalBytes += bytes;
    files.push({ path: pathValue, content: file.content });
  }
  return files;
}

async function startServer() {
  const app = express();
  auth.seedDemoAccounts();
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, service: 'traceline' });
  });

  // --- Accounts & sessions ---------------------------------------------

  app.post('/api/auth/register', (req: Request, res: Response) => {
    const email = auth.normalizeEmail(req.body?.email);
    const name = auth.normalizeName(req.body?.name);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const role: db.Role = req.body?.role === 'manager' ? 'manager' : 'employee';

    if (!auth.EMAIL_PATTERN.test(email)) {
      res.status(400).json({ error: 'Enter a valid email address.' });
      return;
    }
    if (!name || name.length > 80) {
      res.status(400).json({ error: 'Enter a name of at most 80 characters.' });
      return;
    }
    if (password.length < 8 || password.length > 200) {
      res.status(400).json({ error: 'Choose a password of 8 to 200 characters.' });
      return;
    }
    const inviteCode = typeof req.body?.inviteCode === 'string' ? req.body.inviteCode.trim() : '';
    const expectedInvite = process.env.MANAGER_INVITE_CODE?.trim();
    if (role === 'manager' && expectedInvite && inviteCode !== expectedInvite) {
      res.status(403).json({ error: 'Manager sign-up requires the team invite code.' });
      return;
    }
    if (db.findUserByEmail(email)) {
      res.status(409).json({ error: 'An account with that email already exists.' });
      return;
    }

    const user = db.createUser({
      email,
      name,
      role,
      passwordHash: auth.hashPassword(password),
    });
    auth.startSession(res, user.id);
    res.status(201).json({ user: auth.publicUser(user) });
  });

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const email = auth.normalizeEmail(req.body?.email);
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!email || !password) {
      res.status(400).json({ error: 'Enter your email and password.' });
      return;
    }
    if (auth.loginThrottleRemaining(email) === 0) {
      res.status(429).json({
        error: 'Too many failed sign-in attempts. Wait 10 minutes and try again.',
      });
      return;
    }

    const user = db.findUserByEmail(email);
    if (!user || !auth.verifyPassword(password, user.passwordHash)) {
      auth.recordLoginFailure(email);
      const remaining = auth.loginThrottleRemaining(email);
      res.status(401).json({
        error: `Wrong email or password. ${remaining} attempt${remaining === 1 ? '' : 's'} left before a 10-minute lockout.`,
      });
      return;
    }

    auth.clearLoginFailures(email);
    auth.startSession(res, user.id);
    res.json({ user: auth.publicUser(user) });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    auth.endSession(req, res);
    res.json({ ok: true });
  });

  app.get('/api/auth/me', (req: Request, res: Response) => {
    const user = auth.currentUser(req);
    if (!user) {
      res.status(401).json({ user: null });
      return;
    }
    res.json({ user: auth.publicUser(user) });
  });

  // --- Incidents (per-user, role-scoped) --------------------------------

  app.get('/api/incidents', (req: Request, res: Response) => {
    const user = auth.requireUser(req, res);
    if (!user) return;
    const incidents = db
      .listIncidentRows(user)
      .map((row) => toIncidentResponse(user, row));
    res.json({ incidents, deletedCount: db.countDeletedIncidents(user) });
  });

  app.post('/api/incidents', (req: Request, res: Response) => {
    const user = auth.requireUser(req, res);
    if (!user) return;
    const id = db.nextBlankIncidentId(user.id);
    const bundle: IncidentBundle = {
      id,
      title: 'New Uploaded Incident',
      service: 'custom-service',
      severity: 'high',
      createdAt: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC',
      status: 'open',
      artifacts: [],
      chatHistory: [],
    };
    const row = db.insertIncidentRecord(user, bundle, 'open');
    res.status(201).json({ incident: toIncidentResponse(user, row) });
  });

  app.post('/api/incidents/import', (req: Request, res: Response) => {
    const user = auth.requireUser(req, res);
    if (!user) return;
    const incident = parseIncidentPayload(req.body?.incident);
    if (!incident) {
      res.status(400).json({ error: 'The incident payload is invalid.' });
      return;
    }
    const status = deriveIncidentStatus(incident, user.role === 'manager');
    const row = db.insertIncidentRecord(
      user,
      { ...incident, status: status as IncidentBundle['status'] },
      status
    );
    res.status(201).json({ incident: toIncidentResponse(user, row) });
  });

  app.post('/api/incidents/restore', (req: Request, res: Response) => {
    const user = auth.requireUser(req, res);
    if (!user) return;
    res.json({ restored: db.restoreIncidents(user) });
  });

  app.put('/api/incidents/:id', (req: Request, res: Response) => {
    const user = auth.requireUser(req, res);
    if (!user) return;
    const id = String(req.params.id);
    const incident = parseIncidentPayload(req.body?.incident);
    if (!incident || incident.id !== id) {
      res.status(400).json({ error: 'The incident payload is invalid.' });
      return;
    }
    if (!db.findOwnedIncidentRow(user, id)) {
      if (db.findIncidentRow(user, id)) {
        res.status(403).json({
          error: 'Only the employee who owns this incident can edit it.',
        });
        return;
      }
      res.status(404).json({ error: `Incident ${id} was not found.` });
      return;
    }

    const status = deriveIncidentStatus(incident, user.role === 'manager');
    const saved = db.updateIncidentRecord(
      user,
      id,
      { ...incident, status: status as IncidentBundle['status'] },
      status
    );
    if (!saved) {
      res.status(404).json({ error: `Incident ${id} was not found.` });
      return;
    }
    res.json({ incident: toIncidentResponse(user, saved) });
  });

  app.delete('/api/incidents/:id', (req: Request, res: Response) => {
    const user = auth.requireUser(req, res);
    if (!user) return;
    if (!db.softDeleteIncident(user, String(req.params.id))) {
      res.status(404).json({ error: 'Only the employee who owns this incident can delete it.' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/incidents/:id/request-approval', (req: Request, res: Response) => {
    const user = auth.requireUser(req, res);
    if (!user) return;
    const id = String(req.params.id);
    const current = db.findOwnedIncidentRow(user, id);
    if (!current) {
      res.status(404).json({ error: `Incident ${id} was not found.` });
      return;
    }
    if (!current.verificationVerified) {
      res.status(409).json({
        error: 'Run the sandbox and get a verified result before requesting approval.',
      });
      return;
    }
    const updated = db.requestIncidentApproval(user, id);
    if (!updated) {
      res.status(409).json({ error: 'Could not request approval for this incident.' });
      return;
    }
    res.json({ incident: toIncidentResponse(user, updated) });
  });

  app.post('/api/incidents/:id/approve', (req: Request, res: Response) => {
    const manager = auth.requireManager(req, res);
    if (!manager) return;
    const id = String(req.params.id);
    const current = db.findIncidentRow(manager, id);
    if (!current) {
      res.status(404).json({ error: `Incident ${id} was not found.` });
      return;
    }
    if (current.status !== 'approval_requested') {
      res.status(409).json({
        error:
          'A patch can be approved only after the employee requests approval once the sandbox verifies it.',
      });
      return;
    }
    const updated = db.approveIncident(manager.id, id);
    if (!updated) {
      res.status(409).json({ error: 'This patch could not be approved.' });
      return;
    }
    res.json({ incident: toIncidentResponse(manager, updated) });
  });

  // --- Per-user Git token vault ----------------------------------------

  app.get('/api/integrations/token', (req: Request, res: Response) => {
    const user = auth.requireUser(req, res);
    if (!user) return;
    res.json({
      github: { saved: vault.hasToken(user.id, 'github') },
      gitlab: { saved: vault.hasToken(user.id, 'gitlab') },
    });
  });

  app.post('/api/integrations/token', (req: Request, res: Response) => {
    const user = auth.requireUser(req, res);
    if (!user) return;
    if (user.role === 'manager') {
      res.status(403).json({
        error:
          'Managers approve fixes; the employee who owns the incident saves the Git token and opens the pull request.',
      });
      return;
    }
    const provider = req.body?.provider;
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!vault.isTokenProvider(provider)) {
      res.status(400).json({ error: 'provider must be github or gitlab.' });
      return;
    }
    if (token.length < 10 || token.length > 512) {
      res.status(400).json({ error: 'That token does not look valid.' });
      return;
    }
    if (vault.hasToken(user.id, provider)) {
      res.status(409).json({
        error: `A ${provider} token is already saved for this account. It is stored permanently and never asked for again.`,
      });
      return;
    }
    vault.saveToken(user.id, provider, token);
    res.status(201).json({ provider, saved: true });
  });

  app.get('/api/integrations/config', (req: Request, res: Response) => {
    const user = auth.currentUser(req);
    const demoFallback = user?.isDemo === true;
    res.json({
      signedIn: Boolean(user),
      github: {
        configured: Boolean(
          user &&
            (vault.hasToken(user.id, 'github') ||
              (demoFallback && envValue('GITHUB_TOKEN')))
        ),
        repository: envValue('GITHUB_REPO') ?? null,
      },
      gitlab: {
        configured: Boolean(
          user &&
            (vault.hasToken(user.id, 'gitlab') ||
              (demoFallback && envValue('GITLAB_TOKEN')))
        ),
        repository: envValue('GITLAB_PROJECT') ?? null,
      },
    });
  });

  app.post('/api/integrations/pull-request', async (req: Request, res: Response) => {
    try {
      const user = auth.requireUser(req, res);
      if (!user) return;
      if (user.role === 'manager') {
        res.status(403).json({
          error:
            'Managers approve fixes; only the employee who owns the incident can open the pull request.',
        });
        return;
      }
      const input = normalizePullRequestInput(req.body);
      const incidentId =
        typeof req.body?.incidentId === 'string' ? req.body.incidentId.trim() : '';
      if (!incidentId) {
        res.status(400).json({ error: 'incidentId is required.' });
        return;
      }

      const row = db.findIncidentRow(user, incidentId);
      if (!row) {
        res.status(404).json({ error: `Incident ${incidentId} was not found.` });
        return;
      }
      if (row.ownerId !== user.id) {
        res.status(403).json({
          error: 'Only the employee who owns this incident can open the pull request.',
        });
        return;
      }
      if (!row.verificationVerified) {
        res.status(409).json({
          error: 'The sandbox must verify this patch before a pull request can be opened.',
        });
        return;
      }
      if (row.status !== 'approved') {
        res.status(409).json({
          error: `The manager has not approved ${incidentId} yet. A pull request can be opened only once the app shows Approved next to the incident.`,
        });
        return;
      }

      const token =
        vault.getToken(user.id, input.provider) ??
        (user.isDemo
          ? envValue(input.provider === 'github' ? 'GITHUB_TOKEN' : 'GITLAB_TOKEN') ?? null
          : null);
      if (!token) {
        res.status(400).json({
          error:
            input.provider === 'github'
              ? 'Save your GitHub token once in the pull-request panel; it is stored per account and never asked for again.'
              : 'Save your GitLab token once in the pull-request panel; it is stored per account and never asked for again.',
        });
        return;
      }

      const files = filesFromIncidentPayload(row.payload);
      if (files.length === 0) {
        res.status(409).json({
          error: 'The approved incident has no patch files to commit.',
        });
        return;
      }

      const prepared: PullRequestInput = { ...input, files };
      const url =
        prepared.provider === 'github'
          ? await createGitHubPullRequest(prepared, token)
          : await createGitLabPullRequest(prepared, token);
      res.json({ url, provider: prepared.provider });
    } catch (err) {
      if (err instanceof IntegrationRequestError) {
        res.status(err.status).json({ error: err.message });
        return;
      }
      const { status, message } = extractApiErrorMessage(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/incidents/analyze', async (req: Request, res: Response) => {
    try {
      const { title, service, severity, artifacts } = req.body as {
        title?: string;
        service?: string;
        severity?: string;
        artifacts?: IncomingArtifact[];
      };

      if (!Array.isArray(artifacts) || artifacts.length === 0) {
        res.status(400).json({
          error: 'At least one uploaded artifact (logs, metrics, code, or runbook) is required.',
        });
        return;
      }

      const providers = buildProviders();
      const formattedArtifacts = formatArtifactsForPrompt(artifacts);

      const prompt = `You are Traceline, an autonomous senior AI on-call reliability engineer.
Analyze the following production incident bundle and produce a strictly grounded root-cause analysis, a concrete multi-file patch set, a rollback plan, and executable verification tests.

Incident Metadata:
- Title: ${title || 'Production Incident'}
- Service: ${service || 'unknown-service'}
- Reported Severity: ${severity || 'high'}

Uploaded Artifacts (line-numbered):
${formattedArtifacts}

CRITICAL REQUIREMENTS:
1. Every causal step and evidence citation MUST reference real filenames, timestamps, metrics, or line numbers from the artifacts above. Do NOT invent metrics or files that are not in the artifacts.
2. Detect the primary stack in "language": exactly one of "typescript", "python", "go", or "java". Base this on the uploaded code artifacts and stack traces.
3. Return "files" as an array of every uploaded source file that must change (at most 5; do not list unchanged files). For each item:
   - "path": the exact relative path of the uploaded artifact (for example "src/services/checkoutService.ts").
   - "originalCode": the exact unmodified uploaded content. If no code artifact exists, synthesize a minimal runnable module instead.
   - "patchedCode": the complete fixed file, preserving exported symbols, types, imports and signatures.
   - Never use placeholders, ellipses or partial files; every file must be complete.
   - If a fix genuinely needs more than 5 files, choose the smallest coherent set that still makes the tests pass.
4. Write "reproductionTestCode" as a standalone test that imports the changed files using their real relative paths. It MUST FAIL on the original files and PASS on the patched files:
   - typescript: plain Node ESM/TypeScript using import assert from "node:assert/strict"; no vitest, jest or mocha; if the test is asynchronous, use top-level await or an async run() that rethrows.
   - python: a plain Python 3 script using assert; no pytest; import the changed module by its file path.
   - go: a *_test.go file in the same package as the target file, using the testing package; name test functions TestRepro...; use no external modules.
   - java: a public class named ReproTest with a main method; it may reference the changed public classes; throw or call System.exit(1) so failures exit non-zero.
5. Write "regressionTestCode" (optional but strongly recommended) as a second standalone test for existing behavior that is not the bug. It MUST PASS on both the original and patched files. Use the same language conventions and the class name RegressionTest for Java.
6. If no code artifact was uploaded, synthesize the smallest module set matching the stack trace and name the paths accordingly (for example "reproModule.ts").
7. Keep "postmortemDraft" crisp, executive-ready Markdown covering Impact, Root Cause, Timeline, Fix & Verification, and Preventative Action Items.`;

      const { text: rawText, provider } = await generateWithFallback(
        {
          prompt,
          thinking: (process.env.ANALYZE_THINKING === 'high' ? 'high' : 'medium'),
          json: { geminiSchema: ANALYSIS_SCHEMA, validate: validateAnalysis },
        },
        providers
      );
      const parsed = parseJsonLoose(rawText) as AnalysisPayload;

      // Models often answer with a path (src/services/x.ts) when the upload is x.ts.
      const normPath = (value: string) =>
        value.trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
      const codeArtifacts = artifacts.filter((a) => a.category === 'code');

      const rawFiles =
        Array.isArray(parsed.files) && parsed.files.length > 0
          ? parsed.files
          : parsed.targetFile && parsed.originalCode && parsed.patchedCode
            ? [
                {
                  path: parsed.targetFile,
                  originalCode: parsed.originalCode,
                  patchedCode: parsed.patchedCode,
                },
              ]
            : [];

      if (rawFiles.length === 0) {
        res.status(502).json({
          error: 'The model returned no patch files. Re-run Investigation.',
        });
        return;
      }

      const files = rawFiles.slice(0, MAX_PATCH_FILES).map((file, index) => {
        const pathValue =
          safeRelativePath(file.path) ??
          path.basename(file.path || `subject-${index + 1}.ts`);
        const wanted = normPath(file.path);
        const exactMatch = codeArtifacts.find((a) => normPath(a.name) === wanted);
        const baseMatch = codeArtifacts.find(
          (a) => path.basename(normPath(a.name)) === path.basename(wanted)
        );
        const onlyCodeArtifact =
          rawFiles.length === 1 && codeArtifacts.length === 1
            ? codeArtifacts[0]
            : undefined;
        const matchingArtifact = exactMatch ?? baseMatch ?? onlyCodeArtifact;
        const originalCode = matchingArtifact ? matchingArtifact.content : file.originalCode;
        return {
          path: pathValue,
          originalCode,
          patchedCode: file.patchedCode,
          unifiedDiff: computeUnifiedDiff(pathValue, originalCode, file.patchedCode),
          sourceArtifact: matchingArtifact
            ? {
                name: matchingArtifact.name,
                matchedBy: exactMatch
                  ? 'path'
                  : baseMatch
                    ? 'basename'
                    : 'only-code-artifact',
              }
            : { name: null, matchedBy: 'none' as const },
        };
      });

      const primary = files[0];
      const unifiedDiff = files.map((file) => file.unifiedDiff).join('\n');
      const detectedLanguage = SANDBOX_LANGUAGES.includes(parsed.language)
        ? parsed.language
        : inferLanguage(primary.path) ?? 'typescript';

      res.json({
        analysis: {
          ...parsed,
          language: detectedLanguage,
          files,
          targetFile: primary.path,
          originalCode: primary.originalCode,
          patchedCode: primary.patchedCode,
          unifiedDiff,
          sourceArtifact: primary.sourceArtifact,
        },
        provider,
      });
    } catch (err) {
      const { status, message } = extractApiErrorMessage(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/incidents/verify', async (req: Request, res: Response) => {
    try {
      const body = req.body as {
        language?: unknown;
        files?: unknown;
        targetFile?: unknown;
        originalCode?: unknown;
        patchedCode?: unknown;
        reproductionTestCode?: unknown;
        regressionTestCode?: unknown;
      };

      const rawFiles = Array.isArray(body.files)
        ? body.files
        : typeof body.targetFile === 'string' &&
            typeof body.originalCode === 'string' &&
            typeof body.patchedCode === 'string'
          ? [
              {
                path: body.targetFile,
                originalCode: body.originalCode,
                patchedCode: body.patchedCode,
              },
            ]
          : null;
      const reproductionTestCode =
        typeof body.reproductionTestCode === 'string'
          ? body.reproductionTestCode
          : '';
      const regressionTestCode =
        typeof body.regressionTestCode === 'string'
          ? body.regressionTestCode
          : '';

      if (!rawFiles || rawFiles.length === 0 || !reproductionTestCode.trim()) {
        res.status(400).json({
          error: 'files and reproductionTestCode are required.',
        });
        return;
      }
      if (rawFiles.length > MAX_PATCH_FILES) {
        res.status(413).json({
          error: `A patch set can contain at most ${MAX_PATCH_FILES} files.`,
        });
        return;
      }

      const files: Array<{
        path: string;
        originalCode: string;
        patchedCode: string;
      }> = [];
      let totalBytes = 0;
      for (const entry of rawFiles) {
        if (!entry || typeof entry !== 'object') {
          res.status(400).json({ error: 'Every patch file must be an object.' });
          return;
        }
        const file = entry as Record<string, unknown>;
        const pathValue =
          typeof file.path === 'string' ? safeRelativePath(file.path) : null;
        if (!pathValue) {
          res.status(400).json({
            error:
              'Every file path must be a relative path inside the workspace (no absolute paths or ..).',
          });
          return;
        }
        if (
          typeof file.originalCode !== 'string' ||
          typeof file.patchedCode !== 'string'
        ) {
          res.status(400).json({
            error: `originalCode and patchedCode must be strings for ${pathValue}.`,
          });
          return;
        }
        const originalBytes = Buffer.byteLength(file.originalCode);
        const patchedBytes = Buffer.byteLength(file.patchedCode);
        if (originalBytes > MAX_CODE_BYTES || patchedBytes > MAX_CODE_BYTES) {
          res.status(413).json({
            error: `Each file must be at most ${MAX_CODE_BYTES} bytes (${pathValue} is too large).`,
          });
          return;
        }
        totalBytes += originalBytes + patchedBytes;
        files.push({
          path: pathValue,
          originalCode: file.originalCode,
          patchedCode: file.patchedCode,
        });
      }
      if (totalBytes > MAX_PATCH_TOTAL_BYTES) {
        res.status(413).json({
          error: `The whole patch set must be at most ${MAX_PATCH_TOTAL_BYTES} bytes.`,
        });
        return;
      }
      if (
        Buffer.byteLength(reproductionTestCode) > MAX_TEST_BYTES ||
        Buffer.byteLength(regressionTestCode) > MAX_TEST_BYTES
      ) {
        res.status(413).json({
          error: `Each test must be at most ${MAX_TEST_BYTES} bytes.`,
        });
        return;
      }

      const language =
        typeof body.language === 'string' &&
        SANDBOX_LANGUAGES.includes(body.language as SandboxLanguage)
          ? (body.language as SandboxLanguage)
          : inferLanguage(files[0].path) ?? 'typescript';

      const originalFiles = files.map((file) => ({
        path: file.path,
        code: file.originalCode,
      }));
      const patchedFiles = files.map((file) => ({
        path: file.path,
        code: file.patchedCode,
      }));
      const hasRegression = regressionTestCode.trim().length > 0;

      const [before, after, regressionBefore, regressionAfter] = await Promise.all([
        runSandboxAttempt(language, originalFiles, reproductionTestCode, 'repro'),
        runSandboxAttempt(language, patchedFiles, reproductionTestCode, 'repro'),
        hasRegression
          ? runSandboxAttempt(language, originalFiles, regressionTestCode, 'regression')
          : Promise.resolve(null),
        hasRegression
          ? runSandboxAttempt(language, patchedFiles, regressionTestCode, 'regression')
          : Promise.resolve(null),
      ]);

      const regression =
        regressionBefore && regressionAfter
          ? {
              before: regressionBefore,
              after: regressionAfter,
              passed:
                regressionBefore.status === 'passed' &&
                regressionAfter.status === 'passed',
            }
          : undefined;

      // Only a reproduced failure counts: an `errored` original proves nothing.
      // A regression suite must also pass on both variants when one is supplied.
      const verified =
        before.status === 'failed' &&
        after.status === 'passed' &&
        (!regression || regression.passed);

      res.json({
        verification: {
          ranAt: new Date().toISOString(),
          language,
          before,
          after,
          regression,
          verified,
        },
      });
    } catch (err) {
      const { status, message } = extractApiErrorMessage(err);
      res.status(status).json({ error: message });
    }
  });

  app.post('/api/incidents/chat', async (req: Request, res: Response) => {
    try {
      const { incidentTitle, service, artifacts, analysis, verification, question, history } =
        req.body as {
          incidentTitle?: string;
          service?: string;
          artifacts?: IncomingArtifact[];
          analysis?: Record<string, unknown>;
          verification?: Record<string, unknown>;
          question?: string;
          history?: Array<{ role: 'user' | 'assistant'; content: string }>;
        };

      if (!question || !question.trim()) {
        res.status(400).json({ error: 'Question cannot be empty.' });
        return;
      }

      const providers = buildProviders();
      const contextBlock = [
        `Incident: ${incidentTitle || 'Unknown'} (Service: ${service || 'unknown'})`,
        artifacts && artifacts.length > 0
          ? `Artifacts:\n${formatArtifactsForPrompt(artifacts)}`
          : 'No artifacts uploaded.',
        analysis ? `Root Cause Analysis:\n${JSON.stringify(analysis, null, 2)}` : '',
        verification ? `Verification Result:\n${JSON.stringify(verification, null, 2)}` : '',
      ]
        .filter(Boolean)
        .join('\n\n');

      const priorTurns = (history || [])
        .slice(-6)
        .map((m) => `${m.role === 'user' ? 'Engineer' : 'Traceline'}: ${m.content}`)
        .join('\n');

      const { text, provider } = await generateWithFallback(
        {
          prompt: `${contextBlock}\n\nConversation History:\n${priorTurns}\n\nEngineer Question: ${question}`,
          system:
            'You are Traceline, a concise senior SRE / on-call engineer. Answer strictly based on the uploaded artifacts, root cause analysis, and verification output. Cite exact filenames and line numbers whenever possible. Do not fabricate metrics or logs.',
          thinking: 'medium',
        },
        providers
      );

      res.json({ reply: text || 'Unable to generate a response.', provider });
    } catch (err) {
      const { status, message } = extractApiErrorMessage(err);
      res.status(status).json({ error: message });
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(
      `Traceline server running on http://${HOST}:${PORT} (${isProduction ? 'production' : 'development'})`
    );
    try {
      console.log(`AI providers, in order: ${buildProviders().map((p) => p.name).join(' -> ')}`);
    } catch {
      console.log('AI providers: none configured yet. Add GEMINI_API_KEY to .env.');
    }
  });
}

startServer().catch((err) => {
  console.error('Failed to start Traceline server:', err);
  process.exit(1);
});
# Traceline — Quick-Fix Implementation Plan

Target: every item in [PROJECT_REVIEW.md](PROJECT_REVIEW.md) §5 *Quick wins*, expanded into
work packages that can be executed in one sitting (≈1.5–2 developer-days total), plus the
handful of one-line corrections that are inseparable from them.

Everything here is a local edit: no new services, no dependency swaps, no schema migrations,
no changes to the demo data. Each package states the exact files, the change, how to prove it,
and how to undo it.

---

## 0. Pre-flight (do this first — 10 minutes)

### 0.1 There is no git safety net

Verified on 2026-12-02:

```
git rev-parse --show-toplevel  → C:/Users/Sakthivel Rajendran     # repo root is the home dir
git rev-parse --abbrev-ref HEAD → main (unborn, zero commits)
```

The project (`~/Downloads/traceline - Copy`) is untracked inside a home-directory repo with no
commits. So:

- `git diff` / `git checkout --` cannot rescue a bad edit.
- "One commit per package" is only possible after the repo boundary is fixed.

**Action:** take a filesystem snapshot before editing (both are equivalent, pick one):

```bash
cd ".." && tar --exclude=node_modules --exclude=dist -czf traceline-pre-quickfixes.tgz "traceline - Copy"
# or
cp -r "traceline - Copy" "traceline - backup"
```

Do **not** `git init` inside the project or commit the home directory as part of this work; that is
a separate decision for the user. If they want per-package commits, the repo boundary must be
moved to the project directory first (untracked-but-present `node_modules/`, `dist/` are already
covered by [.gitignore](.gitignore)).

### 0.2 Baseline that must still pass before and after every batch

```bash
npm run lint    # tsc --noEmit          → exit 0
npm run build   # vite build            → dist/index.html + assets
```

Currently `npm start` fails (`ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX` at [server.ts:48](server.ts#L48)).
That is the first fix, so `npm start` becomes a *new* check that must pass from Batch A onward.

### 0.3 Two review claims corrected before planning

Re-reading the code changed the shape of two items, so the plan differs from §5 as written:

| Review claim | Actual code | Consequence for this plan |
| --- | --- | --- |
| D8 "silent 350-line truncation" | [server.ts:532-545](server.ts#L532) already appends `... [truncated N additional lines]` and prints `lines=<total>` in the artifact header | Not a quick fix — nothing to un-silence server-side. Remaining real gap is *total* prompt size / no token budget, which is **out of scope** here. Optionally surface a UI badge later. |
| D5 "`npm start` broken" | Broken **and** `vite` is imported unconditionally at [server.ts:12](server.ts#L12), so even a successful start would load dev middleware | Fix must do both: compile the server *and* make the `vite` import lazy. |

Also verified: `motion` is imported nowhere (safe to drop, but that touches the lockfile → QF-13b),
and `dist/` currently contains only the client build (no `server.js`).

---

## 1. Scope

### In scope (13 packages)

| # | Package | Fixes | Effort |
| --- | --- | --- | --- |
| QF-01 | Production build & start | D5 | 45 min |
| QF-02 | Sandbox blast radius: env scrub, caps, loopback bind | D1 (partial) | 45 min |
| QF-03 | Honest verification result (`errored` ≠ reproduced) | D2 | 30 min |
| QF-04 | Approval gate requires proof | D9 | 30 min |
| QF-05 | One real unified-diff module | D6, D17 | 2.5 h |
| QF-06 | `targetFile` matching by basename | D12 | 30 min |
| QF-07 | Persistence: debounce, sanitize, quota banner, no double load | D7, D14 | 1 h |
| QF-08 | Upload caps (size / count) | D7 | 30 min |
| QF-09 | Restore demo incidents + incident JSON export/import | D14, F23 | 1.5 h |
| QF-10 | Chat: timestamps, lightweight markdown, retry | D11, F24-lite | 1.5 h |
| QF-11 | Diff work off the keystroke path | D7 | 20 min |
| QF-12 | Accessibility pass on tabs, queue, live regions | D16 | 1 h |
| QF-13 | Config & repo truth: `.env.example`, README, package.json, `.gitignore` | D4, D18 | 1 h |

### Explicitly out of scope (and why)

- **D3 redaction / provider policy** — needs product decisions (what counts as PII, per-provider
  consent, UI disclosure). Not a "right now" change; also partly covered by QF-02 for secrets.
- **D13 multi-language / bundling-aware sandbox** — needs a real runner design.
- **D7 log virtualization** — needs a windowing primitive; only the cheap `content-visibility`
  hint is included (QF-11).
- **D10 postmortem regeneration** — correct design is a separate endpoint or an appended section
  written after verification; changes the report contract, so it rides with streaming work.
- **F32 test suite / CI** — not included; the plan instead gives each package a manual proof.
  Treat "add Vitest + CI" as the immediate next project (it would have caught QF-01 and QF-03).
- **Auth on `/api/*`** — needs an identity model. QF-02 reduces exposure to loopback by default
  and is the honest half-measure until auth exists.
- **Deleting a lockfile** — machine has Bun installed, so the choice is the user's (see QF-13).

---

## 2. Packages

### QF-01 — Production build & start (D5)

**Files:** [package.json](package.json), [server.ts](server.ts), [.gitignore](.gitignore)

1. `package.json` scripts:

   ```json
   "build": "vite build && npm run build:server",
   "build:server": "esbuild server.ts --platform=node --format=esm --target=node22 --outfile=server.js",
   "start": "node server.js",
   "dev": "tsx server.ts"
   ```

   Transpile-only (no `--bundle`) keeps `node_modules` resolution normal and avoids bundling
   Express. esbuild already exists as a devDependency.

2. Remove the parameter property so `node server.ts` stops being a trap:

   ```ts
   class AllProvidersFailedError extends Error {
     readonly attempts: string[];
     constructor(attempts: string[]) {
       super(`All AI providers failed. ${attempts.join(' | ')}`);
       this.attempts = attempts;
     }
   }
   ```

3. Make `vite` lazy and derive production mode from the entry point, not the shell
   (so it works identically in cmd.exe, PowerShell and bash):

   ```ts
   // top of file: delete `import { createServer as createViteServer } from 'vite';`
   const isCompiledRuntime = !process.argv[1]?.endsWith('.ts');
   const isProduction = process.env.NODE_ENV
     ? process.env.NODE_ENV === 'production'
     : isCompiledRuntime;

   if (!isProduction) {
     const { createServer: createViteServer } = await import('vite');
     ...
   } else { /* express.static(dist) + SPA fallback */ }
   ```

   Because `vite` is only reachable through a dynamic import guarded by `!isProduction`, a
   `npm ci --omit=dev` install can still boot `server.js`. (Moving `vite` to devDependencies is
   then safe but is left to QF-13b to avoid lockfile churn here.)

4. `.gitignore`: add `server.js` (the existing `.env*` line already covers `.env`; keep `!.env.example`).

**Proof**

```bash
rm -rf dist server.js && npm run build && ls -l server.js dist/index.html
npm start            # in background; expect "Traceline server running on http://127.0.0.1:…"
curl -s localhost:3000/api/health          # {"ok":true,...}
curl -s localhost:3000/ | head -3          # built index.html, NOT a Vite dev script
```

Log must not print the Vite dev-server line. Then `npm run dev` must still hot-reload.

**Undo:** revert the script lines; the class/import changes are inert without them.

---

### QF-02 — Sandbox blast radius (D1, partial)

**Files:** [server.ts](server.ts) — `runSandboxAttempt` ([server.ts:591](server.ts#L591)), `/api/incidents/verify` ([server.ts:714](server.ts#L714)), `app.listen` ([server.ts:818](server.ts#L818))

1. Strip the child environment to a minimal allowlist. `execFile` inherits `process.env` by
   default, which is how a generated test can print every Gemini key:

   ```ts
   const CHILD_ENV_KEYS = ['PATH', 'SystemRoot', 'SYSTEMROOT', 'TEMP', 'TMP'] as const;
   function childEnv(tmpDir: string): NodeJS.ProcessEnv {
     const env: NodeJS.ProcessEnv = { NODE_ENV: 'production', HOME: tmpDir, TMPDIR: tmpDir };
     for (const key of CHILD_ENV_KEYS) if (process.env[key]) env[key] = process.env[key];
     return env;
   }
   ```

   ```ts
   await execFileAsync('node', ['--max-old-space-size=256', 'repro.test.mjs'], {
     cwd: tmpDir, env: childEnv(tmpDir), timeout: 4500, maxBuffer: 512 * 1024,
   });
   ```

2. Add hard caps before spawning (413 on violation): `originalCode` + `patchedCode` ≤ 512 KB
   each, `reproductionTestCode` ≤ 128 KB, `targetFile` ≤ 200 chars, and reject non-string bodies.

3. Bind loopback by default: `const HOST = process.env.HOST || '127.0.0.1';`
   `app.listen(PORT, HOST, …)` and log the real host. Document `HOST=0.0.0.0` for containers.
   *(This is a behavior change for anyone reaching the app from another machine — call it out in
   the README, which QF-13 rewrites.)*

4. Keep the existing 4.5 s wall clock; note in code that this is **not** a security boundary
   (no network/FS isolation exists) until F15 ships.

**Proof** — the secrets test, run against a local server:

```bash
curl -s localhost:3000/api/incidents/verify -H 'Content-Type: application/json' -d '{
  "targetFile":"x.ts",
  "originalCode":"export const v = process.env.GEMINI_API_KEY || \"none\";",
  "patchedCode":"export const v = \"none\";",
  "reproductionTestCode":"import {v} from \"\u002e/subject.mjs\"; if (v !== \"none\") { console.log(\"LEAK:\"+v); process.exit(1); } console.log(\"clean\");"
}' | grep -o 'LEAK[^"]*'
```

Expect no `LEAK`. Before the fix it prints a key fragment. Also confirm the server refuses to
start a listener on a non-loopback interface unless `HOST` is set.

**Residual risk (must be stated in the plan, not hidden):** the endpoint still executes untrusted
code. Env scrubbing removes the *credential* exposure, not the CPU/egress risk. Only F15 fixes that.

---

### QF-03 — Honest verification result (D2)

**Files:** [server.ts:736](server.ts#L736), [src/components/PatchVerificationPanel.tsx](src/components/PatchVerificationPanel.tsx) (lines ~300–330)

1. `const verified = before.status === 'failed' && after.status === 'passed';`

2. The "Before Fix" badge currently has two states, so a compile error renders as
   `REPRODUCED FAIL` (line ~314). Make it three-state:

   ```ts
   const beforeBadge =
     verification.before.status === 'failed' ? { text: 'REPRODUCED FAIL', tone: 'red' }
     : verification.before.status === 'passed' ? { text: 'UNEXPECTED PASS', tone: 'amber' }
     : { text: 'COULD NOT RUN', tone: 'amber' };
   ```

   And when the before side errored, replace the headline with an explicit message:
   "The test did not reproduce against the original code — nothing was proven."

**Proof**

- Happy path: verify a real bug/patch pair → `verified: true`.
- Negative case: `originalCode` with a syntax error + valid patch → `verified: false` and the UI
  shows `COULD NOT RUN`, never the green headline. (Previously this returned `verified: true`.)

---

### QF-04 — Approval gate requires proof (D9)

**Files:** [src/components/PatchVerificationPanel.tsx:362-382](src/components/PatchVerificationPanel.tsx#L362), [src/App.tsx](src/App.tsx) `handleToggleApproval`

1. In the panel:

   ```ts
   const isApproved = status === 'approved';
   const canApprove = isApproved || verification?.verified === true;
   ```

   `disabled={!canApprove}`, disabled styling, and helper copy:
   - not verified → "Run the sandbox and get a verified result before approving."
   - `verification` exists but not verified → "The sandbox did not prove this fix. Approval is blocked."
   - approved → keep "Approved (Click to Revoke)".

2. Defense in depth in `App.handleToggleApproval`:

   ```ts
   if (inc.status !== 'approved' && !inc.verification?.verified) return inc;
   ```

   Keep revoke unconditional.

**Proof** — UI only: fresh incident → run investigation → approval button is disabled with the
reason visible; run sandbox until verified → enabled; edit the patch (which clears `verification`)
→ disabled again; approve → revoke works.

---

### QF-05 — One real unified-diff module (D6, D17)

**Files:** new `src/utils/unifiedDiff.ts`; delete [src/utils/artifactParser.ts:250-…](src/utils/artifactParser.ts#L250) diff code; delete [server.ts:485](server.ts#L485) `buildUnifiedDiff`; update imports in [src/App.tsx:18](src/App.tsx#L18) and [src/components/PatchVerificationPanel.tsx:18](src/components/PatchVerificationPanel.tsx#L18); server imports `./src/utils/unifiedDiff.ts`.

Algorithm (single implementation, ~120 lines):

1. Split both sides on `\n`, stripping a trailing `\r` per line; remember whether each side ended
   with a newline.
2. LCS → ops list (reuse the existing DP, but guard against blow-ups:
   if `oldLines.length * newLines.length > 4_000_000`, emit one whole-file hunk and set a
   `truncated`/`wholeFile` flag instead of allocating the matrix).
3. Group ops into hunks: expand each change run by 3 context lines, merge runs whose gap is ≤ 6
   unchanged lines.
4. Emit `@@ -oldStart,oldLen +newStart,newLen @@`, using `<start>,0` for empty ranges, plus
   `\ No newline at end of file` where applicable.
5. Header `--- a/<file>` / `+++ b/<file>` (normalize `\` → `/` so Windows paths still apply).

Deliberately unchanged: the returned string's first lines and the `+`/`-`/space prefixes, so the
existing viewer, copy button and download keep working. Line numbers in the viewer should switch
from diff index to the *new-file* line number for context/added rows and *old-file* for removed
rows — a ~10-line change in the render loop that removes a real review hazard.

**Proof** (scriptable, no test framework needed yet):

```bash
mkdir -p /tmp/dcheck && cd /tmp/dcheck
printf 'export const a = 1;\nexport const b = 2;\n' > before.ts   # plus a real multi-hunk file
# generate the diff via a 6-line node -e import of the built module, then:
git apply --check fix.diff   # must exit 0
git apply --check wrong.diff # must fail
```

Also verify in the UI that a 200-line file with two separated edits renders two `@@` hunks and
the same string downloads byte-identically.

**Risk:** this is the one package where a subtle off-by-one produces a diff that looks fine but
does not apply. The `git apply --check` step is mandatory, not optional.

---

### QF-06 — `targetFile` matching (D12)

**Files:** [server.ts:694-698](server.ts#L694)

```ts
const normPath = (value: string) =>
  value.trim().replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
const want = normPath(parsed.targetFile);
const codeArtifacts = artifacts.filter((a) => a.category === 'code');
const exact = codeArtifacts.find((a) => normPath(a.name) === want);
const byBase = codeArtifacts.find(
  (a) => path.basename(normPath(a.name)) === path.basename(want)
);
const only = codeArtifacts.length === 1 ? codeArtifacts[0] : undefined;
const match = exact ?? byBase ?? only;
```

Return the provenance so the UI can be honest:

```ts
sourceArtifact: match
  ? { name: match.name, matchedBy: exact ? 'path' : byBase ? 'basename' : 'only-code-artifact' }
  : { name: null, matchedBy: 'none' }
```

Add `sourceArtifact` as an optional field on `RootCauseAnalysis` in
[src/types/incident.ts](src/types/incident.ts) and render a one-line note above the diff when
`matchedBy === 'none'` ("No uploaded file matched — this patch was authored by the model").

**Proof:** upload `checkoutService.ts`, then simulate a model returning
`src/services/checkoutService.ts` (edit the request in devtools or unit-call the handler) →
`analysis.originalCode` must equal the upload, not model text, and `matchedBy` must be `basename`.

---

### QF-07 — Persistence hygiene (D7, D14)

**Files:** [src/App.tsx:52-73](src/App.tsx#L52)

1. **Fix the double load** — first render calls `loadInitialIncidents()` twice (once for
   `incidents`, once for `activeIncidentId`), and falls back to the hardcoded `'INC-402'` even if
   that preset was deleted:

   ```ts
   const [incidents, setIncidents] = useState<IncidentBundle[]>(loadInitialIncidents);
   const [activeIncidentId, setActiveIncidentId] = useState<string>(() => incidents[0]?.id ?? '');
   ```

2. **Debounce writes** (currently every keystroke re-stringifies every incident, artifacts
   included) and flush on unload:

   ```ts
   useEffect(() => {
     const timer = setTimeout(() => persist(), 500);
     return () => clearTimeout(timer);
   }, [incidents, deletedPresetIds]);
   useEffect(() => {
     const flush = () => persist();
     window.addEventListener('pagehide', flush);
     return () => window.removeEventListener('pagehide', flush);
   }, [incidents, deletedPresetIds]);
   ```

3. **Report quota failure instead of `console.warn`**: `const [storageError, setStorageError] =
   useState<string | null>(null)`; on `QuotaExceededError` set "Work is not being saved — browser
   storage is full. Export this incident to keep it." Render it as a persistent amber banner
   (distinct from the red request-error banner), clearing on the next successful write.

4. **Sanitize hydration** so old/corrupt payloads cannot blank the page:

   ```ts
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
     };
   }
   ```

   Apply in `loadInitialIncidents`, dropping `null`s.

**Proof:** (a) typing in the title no longer freezes with large artifacts; (b) fill `localStorage`
with ~4.5 MB dummy data, then edit → amber banner appears and the app keeps working; (c) set
`traceline.customIncidents.v1` to `[{"id":"X"}]` → app loads, incident has empty arrays;
(d) delete the incident that is active, reload → a valid incident is active.

---

### QF-08 — Upload caps (D7)

**Files:** [src/components/ArtifactsPanel.tsx:119-131](src/components/ArtifactsPanel.tsx#L119)

```ts
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_ARTIFACTS = 25;
```

In `ingestFileList`: skip files over the size limit, stop at the count limit (counting existing
`artifacts`), and surface a dismissible inline notice in the upload section listing what was
skipped and why. Paste path: same size check on `pasteContent`, plus a `maxLength` hint.

**Proof:** upload a 2 MB log → skipped with a clear message, no partial state; upload 30 small
files → 25 accepted, notice says 5 were skipped; the 1 MB file still parses and charts.

---

### QF-09 — Restore demos + incident export/import (D14, F23)

**Files:** [src/components/Sidebar.tsx](src/components/Sidebar.tsx), [src/App.tsx](src/App.tsx)

1. Sidebar footer (below the queue): two quiet buttons — "Restore demo incidents"
   (visible only when `deletedPresetIds.length > 0`, shows the count) and "Export incident".
   Plus a small "Import" button backed by a hidden `<input type="file" accept=".json">`.
2. App:
   - `handleRestorePresets()` → `setDeletedPresetIds([])` and merge in any preset ids not present.
   - `handleExportIncident()` → download `{ version: 1, exportedAt, incident }` as
     `<id>-incident.json` (`application/json`).
   - `handleImportIncident(file)` → parse, accept either the envelope or a bare bundle,
     run `sanitizeIncident`, confirm via `window.confirm` if the id already exists ("Replace
     existing INC-xxx?"), then insert/replace and activate it. Reject non-JSON with a banner.
3. Because imported bundles may reference presets, keep `PRESET_IDS` handling as-is: an imported
   preset id should be treated as a custom copy (drop it from the deleted set, do not re-add the
   preset).

**Proof:** delete a demo → button appears → restore → 3 demos back; export an incident, clear
localStorage, reload, import the file → same status/analysis/chat present; import a corrupt file →
banner, no crash; import a file whose id exists → confirm prompt, replacement only on OK.

---

### QF-10 — Chat: timestamps, markdown, retry (D11, F24-lite)

**Files:** [src/components/PostmortemChatPanel.tsx](src/components/PostmortemChatPanel.tsx), new `src/components/MarkdownBlock.tsx`, [src/App.tsx](src/App.tsx)

1. **Timestamps:** render `new Date(msg.timestamp).toLocaleTimeString([], {hour:'2-digit',
   minute:'2-digit'})` next to the role label (the field is already stored, never shown).
2. **Markdown:** no dependency. Add `MarkdownBlock` that parses a small subset into React nodes
   (no `dangerouslySetInnerHTML`): fenced ``` blocks → `<pre><code>`, headings `#`–`###`, unordered
   and ordered lists, `**bold**`, `` `inline code` ``, paragraphs. Use it for assistant messages
   and for `postmortemDraft` (replacing the raw `<pre>` at
   [PostmortemChatPanel.tsx:102](src/components/PostmortemChatPanel.tsx#L102)), keeping a
   "Copy raw Markdown" affordance and the `.md` export.
   Parser must be linear (split lines, no backtracking regex) — the input is model output, capped
   at the response length.
3. **Retry:** track `chatError: { incidentId, message } | null` in App. On failure, render the
   error inline in the chat plus a "Retry" button; `handleSendChatMessage(question, { appendUser })`
   re-sends the last user message without duplicating it. Clear `chatError` on success or when
   switching incidents.
4. **Scope error banners to the incident:** only render the banner when
   `chatError.incidentId === activeIncident.id`.

**Proof:** ask a question with the provider key unset → error appears inside the chat with a
working Retry (and message history is not duplicated); answer containing a fenced code block and a
list renders as such; timestamps appear on every bubble; a postmortem with headings renders styled.

---

### QF-11 — Diff work off the keystroke path (D7)

**Files:** [src/components/PatchVerificationPanel.tsx:85](src/components/PatchVerificationPanel.tsx#L85), [src/App.tsx:222-232](src/App.tsx#L222)

1. Wrap the panel's diff in `useMemo(..., [analysis.targetFile, analysis.originalCode,
   analysis.patchedCode])` so it recomputes on actual changes, not on every render (tab switch,
   verification state, copy state).
2. Delete the `computeUnifiedDiff` call in `handleUpdatePatchAndTest` — it runs LCS on every
   keystroke and stores a value the UI never reads. Leave the `unifiedDiff` field untouched
   (it stays the last server-generated value); the viewer always computes live.
3. Cheap log-viewer relief: add `content-visibility: auto` + `contain-intrinsic-size` to log rows
   in [ArtifactsPanel.tsx:474](src/components/ArtifactsPanel.tsx#L474) (Tailwind arbitrary
   properties) so 100k-line files stop painting off-screen rows.

**Proof:** open a 2,000-line patch, type for ~10 s → no typing lag; Chrome Performance panel shows
no repeated LCS frames on scroll; diff still matches after editing.

---

### QF-12 — Accessibility pass (D16)

**Files:** [HeaderBar.tsx](src/components/HeaderBar.tsx), [Sidebar.tsx](src/components/Sidebar.tsx), [ArtifactsPanel.tsx](src/components/ArtifactsPanel.tsx), [PostmortemChatPanel.tsx](src/components/PostmortemChatPanel.tsx), [PatchVerificationPanel.tsx](src/components/PatchVerificationPanel.tsx), [App.tsx](src/App.tsx)

1. Tabs → real tab semantics: wrapper `role="tablist" aria-label="Workbench"`, each button
   `role="tab" aria-selected={isActive} aria-controls={`panel-${id}`} id={`tab-${id}`}`;
   in App wrap the active panel in `<div role="tabpanel" id={...} aria-labelledby={...}>`.
2. Sidebar queue: `aria-current={isActive ? 'true' : undefined}`, and give the delete button a
   `focus-visible` ring (already present) plus `aria-describedby` naming the incident title.
3. Live regions: chat list `aria-live="polite" aria-busy={isChatting}`; verification section
   `role="status" aria-busy={isVerifying}`; analysis skeleton gets `aria-busy` + an offscreen
   "Investigation running" text.
4. Label the `pre` blocks (diff, execution output, artifact viewer) with `aria-label`
   ("Unified diff for <file>", "Sandbox output for original code", etc.).
5. Keep the existing `+`/`-` diff prefixes and log level text — they are the non-color cues.

**Proof:** tab through the header with a keyboard only → focus order is tabs → content; VoiceOver/
NVDA announces tab selection and the chat/verification updates; axe DevTools has no
`aria-*` violations in the four tabs.

---

### QF-13 — Config & repo truth (D4, D18)

**Files:** [.env.example](.env.example), [README.md](README.md), [package.json](package.json), [.gitignore](.gitignore)

1. **`.env.example`** — document every variable the code reads, with defaults and one-line notes:

   ```
   GEMINI_API_KEY / GEMINI_API_KEY_2 / GEMINI_API_KEY_3
   GEMINI_FALLBACK_MODEL
   ALT_API_BASE_URL / ALT_API_KEY / ALT_MODEL / ALT_TIMEOUT_MS
   OLLAMA_BASE_URL / OLLAMA_MODEL / OLLAMA_TIMEOUT_MS
   ANALYZE_THINKING=medium|high
   PORT=3000
   HOST=127.0.0.1
   ```

   Note explicitly: `dotenv` loads **`.env`** (not `.env.local`), and the current `.env.example`
   `APP_URL` entry is unused by the code — drop it.
   Do not echo upstream error bodies to clients (`extractApiErrorMessage` returns raw text at the
   end); cap it to a generic message + log the detail server-side.

2. **README** — replace the AI Studio boilerplate: what Traceline is, architecture (client /
   server / provider chain / sandbox), endpoint table with request shapes, env table, dev vs build
   vs start, limits (10 MB body, 512 KB code, 4.5 s sandbox, 350 prompt lines), security caveats
   (unauthenticated API, untrusted-code execution — see the review), and the AI Studio provenance.

3. **`package.json`** — `"name": "traceline"`, `"version": "0.1.0"`, `"description": …`,
   keep `lint` and add `"typecheck": "tsc --noEmit"` (alias, so existing muscle memory works).

4. **`.gitignore`** — add `server.js` only (`.env*` already covers `.env`; keep `!.env.example`).

5. **Needs a user decision (do not guess):** there are two lockfiles and Bun is installed on this
   machine. Either delete `bun.lock` (npm is what the scripts and CI would use) or delete
   `package-lock.json` (and document `bun install`). QF-01 assumes npm. Do this last, alone, so a
   botched install is trivially revertible.

6. *Optional, separate:* drop unused `motion` + `autoprefixer` from `package.json` and run one
   `npm install` to refresh the lockfile. Skip if the lockfile decision is still open.

**Proof:** `cp .env.example .env`, fill a key, `npm run dev` boots and logs the provider chain;
README steps work from a clean `node_modules`; `npm start` still works after `npm ci --omit=dev`
(verify with a temp `npm_config_omit=dev` install or a Dockerfile later).

---

## 3. Execution order

Three batches; stop and verify after each. Order is chosen so every later package rests on a
working build and an honest sandbox result.

### Batch A — safety & correctness (≈2 h)

1. **QF-01** build/start (nothing else can be verified in production mode until this passes)
2. **QF-02** sandbox env/caps/bind
3. **QF-03** verification truth
4. **QF-04** approval gate
5. **QF-06** `targetFile` matching (30 lines, no dependencies)

Gate: `npm run lint && npm run build && npm start` + the curl checks in QF-01/QF-02, plus the
negative verification case from QF-03 and the UI gate check from QF-04.

### Batch B — evidence quality on screen (≈3.5 h)

6. **QF-05** shared real diff (+ `git apply --check` proofs)
7. **QF-11** memoize diff / drop keystroke LCS / log row `content-visibility`
8. **QF-08** upload caps
9. **QF-07** persistence debounce + sanitize + quota banner

Gate: lint/build, the diff apply test, and the four UI reproductions from QF-07/QF-08.

### Batch C — workflow & polish (≈3.5 h)

10. **QF-09** restore demos + export/import
11. **QF-10** chat timestamps/markdown/retry
12. **QF-12** accessibility
13. **QF-13** config, README, package metadata, lockfile decision

Gate: full lint/build/start, a complete demo pass over the four tabs (upload → investigate →
verify → approve → export → reimport), and axe clean.

---

## 4. Global verification matrix

| Check | Command / action | Passes when |
| --- | --- | --- |
| Types | `npm run lint` | exit 0 |
| Client build | `npm run build` | exit 0, `dist/index.html` newer, no new warnings |
| Server build | `ls -l server.js` | file exists, starts with the ESM import block |
| Prod boot | `npm start` + `curl /api/health` | `{ok:true}`, no Vite line in the log |
| Dev boot | `npm run dev` | app loads, HMR works, `/api/health` ok |
| Diff validity | `git apply --check` on a generated multi-hunk diff | exit 0 (and a wrong diff fails) |
| Sandbox secrets | QF-02 curl | no `LEAK` in output |
| Honest verification | error-before + valid-after | `verified: false`, badge `COULD NOT RUN` |
| Approval gate | UI, unverified incident | button disabled with reason |
| Persistence | quota + corrupt-payload repros | banner shown; app still renders |
| Export/import | export → clear → import | identical incident restored |
| Accessibility | keyboard-only + axe | tab semantics, live announcements, no violations |

None of these require a network provider key except the live analysis/chats in Batch C; if no key
is configured, exercise those against the local Ollama provider or skip and record it as
"not exercised" rather than "passed".

---

## 5. Risks

| Risk | Mitigation |
| --- | --- |
| No git history to revert to | Filesystem snapshot in §0.1; do one package at a time |
| Hunk range math off by one | `git apply --check` gate; keep the old single-hunk output behind a temporary flag until green |
| `HOST=127.0.0.1` breaks a remote demo | Documented override; log the bound host loudly |
| Debounced persistence loses the last edit | `pagehide` flush + banner on write failure |
| Markdown parser XSS | Parse to React nodes only; never `dangerouslySetInnerHTML`; no HTML pass-through |
| Approval gate makes the demo feel stuck | Blocked copy explains exactly which step unlocks it, with a "Run sandbox" shortcut in the same section |
| Env scrubbing breaks Windows child | Keep `PATH`, `SystemRoot`, `TEMP`; test on this machine |
| Lockfile deletion breaks installs | Last, isolated step; confirm with the user first |

---

## 6. Definition of done

- All 13 packages merged, each with the proof from its section recorded.
- `npm run lint`, `npm run build`, `npm start`, `npm run dev` all green; `server.js` ignored.
- No secret is reachable from sandboxed code; approval is impossible without a verified result;
  a diff produced by the app applies with `git apply` and a diff from different code does not.
- One diff implementation, one set of analysis types on the wire.
- README describes what the app actually does, including its security caveats.
- Known residuals written down, not implied fixed: unauthenticated API (needs auth), no real
  isolation (needs F15), no redaction (needs D3/F12), no tests (needs F32), single-file TS sandbox
  (needs F14/D13), postmortem still generated pre-verification (needs D10).

## 7. Suggested next project after this plan

F32 first (Vitest for `unifiedDiff` + `artifactParser` + a Supertest contract test for
`/verify`, and a CI workflow) — it locks in QF-03/QF-05, which are the two fixes most likely to
silently regress. Then D10 (postmortem after verification) and F1 (streaming + cancel), because
they are the remaining places where the UI's claims outrun the backend's behavior.

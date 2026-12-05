# Traceline

**Live app:** <https://traceline-rkx4.onrender.com>

The free Render instance sleeps when idle, so the first load can take ~30 seconds.

An incident workbench: upload logs, metrics, source code and past runbooks, get a cited
root-cause analysis and a proposed multi-file patch, run reproduction and regression tests
against the original and patched code in a restricted sandbox, then sign off, open a pull
request, and export a postmortem.

## Architecture

- **Client** — React 19 + Vite + Tailwind, in `src/`. The app opens on a sign-in page. Four
  workbench tabs: Artifacts & Telemetry, Root Cause, Patch & Verification, and Postmortem
  & Q&A. Each incident is saved to the server for its owner; incidents can also be exported and
  imported as JSON.
- **Accounts** — two roles. An **employee** uploads evidence, prepares the patch and verifies it
  in the sandbox. A **manager** sees every incident and has one write action: approve the fix.
  Passwords use `scrypt`; sessions are a 32-byte token whose SHA-256 hash is stored in SQLite and
  sent as an `HttpOnly` cookie. Failed sign-ins lock an email for 10 minutes after 5 attempts.
- **Storage** — SQLite through Node's built-in `node:sqlite` at `data/traceline.db` (created and
  seeded on first start, gitignored). All access lives in `server/db.ts`.
- **Patch sets** — analysis returns `files[]` (up to 5, plus the detected `language` and an
  optional regression test). The Patch tab shows one combined unified diff, per-file edit tabs,
  a verification history, a one-click “Roll Back Patch”, and a pull-request form. Older saved
  incidents with only a single `targetFile` still load.
- **Server** — `server.ts` exposes the JSON endpoints below and, in development, serves the Vite app.
  Analysis and chat fan out across a provider chain: Gemini keys (up to 3) → Gemini fallback
  model → any OpenAI-compatible `ALT_*` endpoint → local Ollama, with retries, timeouts and a
  60 s per-provider cooldown.
- **Verification sandbox** — `POST /api/incidents/verify` runs the original and patched variants
  of every file in separate temporary directories. TypeScript/JavaScript is bundled with esbuild;
  Python 3, Go (1.22+) and JDK 17+ use their own toolchains. A run is `verified` only when the
  reproduction test fails on the original and passes on the patch, and, if a regression test is
  supplied, that it passes on both variants. Missing toolchains or compile errors are reported as
  `errored`, never as a proven fix.
- **Diff engine** — one shared module, `src/utils/unifiedDiff.ts`, used by both the client viewer
  and the server response. It emits real hunks with 3 lines of context, so output applies with
  `git apply`.
- **Approval gate** — after a verified sandbox run the employee requests manager approval; the
  server moves the incident to `approval_requested`. A manager's approve call moves it to
  `approved`. The status is always derived server-side from the stored proof, so a browser cannot
  self-approve.
- **Git handoff** — once an incident shows `approved`, the Patch tab can ask the server to commit
  the approved patch to a new branch and open a GitHub pull request or a GitLab merge request.
  Each user saves their Git token once; it is encrypted with AES-256-GCM (`TOKEN_ENCRYPTION_KEY`),
  stored per account, never returned by the API, and only the owner can open the pull request.

## Endpoints

| Endpoint | Body | Response |
| --- | --- | --- |
| `POST /api/auth/register` | `{ email, name, password, role, inviteCode? }` | `{ user }` + session cookie |
| `POST /api/auth/login` | `{ email, password }` | `{ user }` + session cookie |
| `POST /api/auth/logout` | — | `{ ok }` |
| `GET /api/auth/me` | — | `{ user }` or 401 |
| `GET /api/incidents` | — | `{ incidents[], deletedCount }` (employees: own; managers: all) |
| `POST /api/incidents` | — | `{ incident }` (new blank incident) |
| `POST /api/incidents/import` | `{ incident }` | `{ incident }` |
| `POST /api/incidents/restore` | — | `{ restored }` |
| `PUT /api/incidents/:id` | `{ incident }` | `{ incident }` (owner only) |
| `DELETE /api/incidents/:id` | — | `{ ok }` (owner only, soft delete) |
| `POST /api/incidents/:id/request-approval` | — | `{ incident }` (owner, verified only) |
| `POST /api/incidents/:id/approve` | — | `{ incident }` (manager only) |
| `POST /api/incidents/analyze` | `{ title, service, severity, artifacts[] }` | `{ analysis, provider }` |
| `POST /api/incidents/verify` | `{ language, files[], reproductionTestCode, regressionTestCode? }` | `{ verification }` |
| `POST /api/incidents/chat` | `{ incidentTitle, service, artifacts[], analysis, verification, question, history[] }` | `{ reply, provider }` |
| `GET /api/integrations/token` | — | `{ github: { saved }, gitlab: { saved } }` |
| `POST /api/integrations/token` | `{ provider, token }` | `{ provider, saved }` (once per account) |
| `GET /api/integrations/config` | — | `{ signedIn, github: { configured, repository }, gitlab: { configured, repository } }` |
| `POST /api/integrations/pull-request` | `{ incidentId, provider, repository, baseBranch, branchName, title, body }` | `{ url, provider }` |

`pull-request` commits the approved patch stored on the server (the client cannot substitute
files) and fails unless the incident is `approved`, verified, and the caller owns it.

`analyze` returns `analysis.files[]` with `path`, `originalCode`, `patchedCode`, a per-file
`unifiedDiff`, and `sourceArtifact` match metadata. `verify` also accepts the legacy
`{ targetFile, originalCode, patchedCode, reproductionTestCode }` shape, including tests that
import `./subject.mjs`.

Request bodies are capped at 10 MB. A patch set is capped at 6 files, 512 KB per file and
1 MB total; each test is capped at 128 KB. Each verification runs one reproduction test and
one optional regression test against both the original and patched files; outputs are capped at
512 KB.

## Configuration

Copy `.env.example` to `.env` (`dotenv` loads `.env`, not `.env.local`) and set at least one
provider key. Accounts and pull requests additionally use:

- `TOKEN_ENCRYPTION_KEY` — encrypts each saved Git token. Keep it stable, or users have to save
  their token again after a restart.
- `MANAGER_INVITE_CODE` — optional; when set, manager sign-up requires it.
- `SESSION_TTL_DAYS` — session cookie lifetime (default 7).
- `GITHUB_REPO` (optional default repository) and `GITLAB_PROJECT` / `GITLAB_BASE_URL`.
- `GITHUB_TOKEN` / `GITLAB_TOKEN` — fallback for the demo accounts only, so the demo employee can
  open a pull request without pasting a token. Real users save their own token once in the
  pull-request panel; managers never see that panel.

The server binds `127.0.0.1` by default. Set `HOST=0.0.0.0` only behind a trusted proxy.

## Run

```bash
npm install
cp .env.example .env    # then fill in a provider key
npm run dev             # tsx server.ts + Vite dev middleware, hot reload
```

Production:

```bash
npm run build           # vite build + esbuild server.ts -> server.js
npm start               # node server.js (NODE_ENV=production, serves dist/)
```

Other scripts: `npm run lint` / `npm run typecheck` (both `tsc --noEmit`), `npm run clean`.

## Demo accounts

- Employee: `demo.employee@traceline.dev`
- Manager: `demo.manager@traceline.dev`
- Password: `TraceDemo!23`

The sign-in page lists them; the demo employee starts with three sample incidents.

## Deploy

The server needs a long-running Node process with a writable filesystem — Node 24 for
`node:sqlite`, plus local toolchains for the verification sandbox — so it deploys to a container
host, not a static or edge platform.

**Render (one click):**

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/rsakthivel08/TRACELINE)

`render.yaml` uses Render's **native Node runtime** (no Docker build). Its build command installs
the dependencies itself (`npm ci --include=dev`) and then runs `npm run build` (Vite client +
compiled `server.js`); Render's own install step is skipped with `SKIP_INSTALL_DEPS`, because that
step runs outside the build directory and left `vite` off the PATH. Start is `npm start`. The
blueprint asks for `GEMINI_API_KEY`, sets `HOST=0.0.0.0`, pins `NODE_VERSION` and generates
`TOKEN_ENCRYPTION_KEY` (add `MANAGER_INVITE_CODE` later in the dashboard if you want manager
sign-up gated). The first boot creates the database and seeds the demo accounts at the URL Render
shows in the dashboard.

Only the Node toolchain is present there, so TypeScript/JavaScript verification runs while Python,
Go and Java patches report `errored` (missing toolchain) instead of a proven fix.

The free instance has an ephemeral filesystem, so `data/traceline.db` resets on redeploy or when
the service idles out (the demo accounts are reseeded). For durable accounts, incidents and saved
Git tokens, move the plan to `starter` and mount a disk at `/opt/render/project/src/data`, as
noted in `render.yaml`.

Any container host can use the included `Dockerfile`, which also installs Python for the sandbox:

```bash
docker build -t traceline .
docker run -p 3000:3000 -e HOST=0.0.0.0 -e GEMINI_API_KEY=... -e TOKEN_ENCRYPTION_KEY=... \
  -v traceline-data:/app/data traceline
```

Originally scaffolded with AI Studio.

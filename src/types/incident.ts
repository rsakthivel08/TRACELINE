export type ArtifactCategory = 'logs' | 'metrics' | 'code' | 'runbook';

export type SandboxLanguage = 'typescript' | 'python' | 'go' | 'java';

export type IncidentStatus =
  | 'open'
  | 'investigating'
  | 'patch_ready'
  | 'verified'
  | 'approval_requested'
  | 'approved';

export type IncidentSeverity = 'critical' | 'high' | 'medium';

export interface ParsedLogLine {
  lineNumber: number;
  timestamp: string;
  level: 'ERROR' | 'WARN' | 'INFO' | 'DEBUG';
  message: string;
  raw: string;
}

export interface MetricSeriesPoint {
  label: string;
  values: Record<string, number>;
}

export interface ParsedArtifactSummary {
  lineCount: number;
  errorCount?: number;
  warnCount?: number;
  metricKeys?: string[];
  metricPoints?: MetricSeriesPoint[];
  language?: string;
}

export interface ArtifactFile {
  id: string;
  name: string;
  category: ArtifactCategory;
  sizeBytes: number;
  content: string;
  summary: ParsedArtifactSummary;
}

export interface CausalStep {
  stepNumber: number;
  timestampOrOffset: string;
  component: string;
  observation: string;
  evidenceRef: string;
}

export interface EvidenceCitation {
  fileName: string;
  lineRange: string;
  excerpt: string;
  significance: string;
}

export interface PastIncidentMatch {
  incidentId: string;
  similarityNote: string;
  appliedLesson: string;
}

/** How a code artifact was matched to a proposed patch file. */
export interface PatchSourceMatch {
  name: string | null;
  matchedBy: 'path' | 'basename' | 'only-code-artifact' | 'none';
}

export interface PatchFile {
  path: string;
  originalCode: string;
  patchedCode: string;
  unifiedDiff: string;
  /** 'none' means no uploaded code artifact matched, so the model authored it. */
  sourceArtifact?: PatchSourceMatch;
}

export interface RootCauseAnalysis {
  summary: string;
  severityAssessment: string;
  rootCauseTitle: string;
  confidenceRationale: string;
  causalChain: CausalStep[];
  evidenceCitations: EvidenceCitation[];
  matchedPastIncidents: PastIncidentMatch[];
  /** Detected stack for the sandbox; older saved analyses default to TypeScript. */
  language?: SandboxLanguage;
  /** Patch set; older saved analyses only have the single-file fields below. */
  files?: PatchFile[];
  targetFile: string;
  originalCode: string;
  patchedCode: string;
  unifiedDiff: string;
  /** Which uploaded artifact supplied originalCode; 'none' means the model authored it. */
  sourceArtifact?: PatchSourceMatch;
  rollbackPlan: string;
  reproductionTestCode: string;
  /** Optional test for existing behavior; must pass on original and patched code. */
  regressionTestCode?: string;
  postmortemDraft: string;
}

export interface SandboxExecutionSide {
  status: 'passed' | 'failed' | 'errored';
  exitCode: number | null;
  durationMs: number;
  stdout: string;
  stderr: string;
}

export interface RegressionResult {
  before: SandboxExecutionSide;
  after: SandboxExecutionSide;
  passed: boolean;
}

export interface VerificationResult {
  ranAt: string;
  language?: SandboxLanguage;
  before: SandboxExecutionSide;
  after: SandboxExecutionSide;
  regression?: RegressionResult;
  verified: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: string;
}

export interface IncidentBundle {
  id: string;
  title: string;
  service: string;
  severity: IncidentSeverity;
  createdAt: string;
  status: IncidentStatus;
  approvedAt?: string;
  /** When the employee asked the manager to review the verified patch. */
  approvalRequestedAt?: string;
  /** The manager who approved the patch. */
  approvedBy?: string;
  /** Server-assigned owner; only the owner can edit an incident. */
  ownerId?: string;
  ownerName?: string;
  /** False for a manager reading someone else's incident. */
  canEdit?: boolean;
  /** True for a manager reading someone else's incident. */
  canApprove?: boolean;
  artifacts: ArtifactFile[];
  analysis?: RootCauseAnalysis;
  verification?: VerificationResult;
  /** Every sandbox run for this incident, newest first. */
  verificationHistory?: VerificationResult[];
  /** When the patch was rolled back to the original code. */
  rolledBackAt?: string;
  chatHistory: ChatMessage[];
}

export type WorkbenchTab = 'artifacts' | 'root-cause' | 'patch' | 'postmortem';

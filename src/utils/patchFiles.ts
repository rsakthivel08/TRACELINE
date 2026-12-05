import type {
  PatchFile,
  RootCauseAnalysis,
  SandboxLanguage,
} from '../types/incident';
import { computeUnifiedDiff } from './unifiedDiff';

const LANGUAGE_LABELS: Record<SandboxLanguage, string> = {
  typescript: 'TypeScript',
  python: 'Python',
  go: 'Go',
  java: 'Java',
};

/** Language from a file extension; null when the stack is not supported. */
export function languageFromPath(filePath: string): SandboxLanguage | null {
  const extension = filePath.split('.').pop()?.toLowerCase();
  switch (extension) {
    case 'ts':
    case 'tsx':
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return 'typescript';
    case 'py':
      return 'python';
    case 'go':
      return 'go';
    case 'java':
      return 'java';
    default:
      return null;
  }
}

/** All patch files, including saved incidents that only have the legacy single file. */
export function getAnalysisFiles(analysis: RootCauseAnalysis): PatchFile[] {
  if (Array.isArray(analysis.files) && analysis.files.length > 0) {
    return analysis.files;
  }
  const path = analysis.targetFile || 'subject.ts';
  return [
    {
      path,
      originalCode: analysis.originalCode ?? '',
      patchedCode: analysis.patchedCode ?? '',
      unifiedDiff:
        analysis.unifiedDiff ?? computeUnifiedDiff(path, analysis.originalCode, analysis.patchedCode),
      sourceArtifact: analysis.sourceArtifact,
    },
  ];
}

export function getAnalysisLanguage(analysis: RootCauseAnalysis): SandboxLanguage {
  if (analysis.language) return analysis.language;
  const [first] = getAnalysisFiles(analysis);
  return languageFromPath(first?.path || analysis.targetFile || '') ?? 'typescript';
}

/** Files with diffs recomputed from the current code, so edits update immediately. */
export function getLiveFiles(analysis: RootCauseAnalysis): PatchFile[] {
  return getAnalysisFiles(analysis).map((file) => ({
    ...file,
    unifiedDiff: computeUnifiedDiff(file.path, file.originalCode, file.patchedCode),
  }));
}

export function getCombinedDiff(files: PatchFile[]): string {
  return files.map((file) => file.unifiedDiff).join('\n');
}

export function hasPatchChanges(files: PatchFile[]): boolean {
  return files.some((file) => file.originalCode !== file.patchedCode);
}

export function languageLabel(language: SandboxLanguage): string {
  return LANGUAGE_LABELS[language];
}

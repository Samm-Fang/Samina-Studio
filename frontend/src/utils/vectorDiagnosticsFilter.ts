import type { VectorDiagnosticItem } from "../api/types";

/**
 * Vector printability diagnostic kinds that are noisy and do not affect actual
 * printing, so they are suppressed in user-facing UI while real warnings remain visible.
 */
export const SUPPRESSED_VECTOR_DIAGNOSTIC_KINDS: ReadonlySet<string> = new Set([
  "narrow_feature",
  "narrow_bridge",
]);

const SUPPRESSED_VECTOR_WARNING_RE = /^Vector\s+(?:narrow_feature|narrow_bridge)\b/i;
const VECTOR_OVERFLOW_WARNING_RE =
  /^\.\.\.\s*and\s+\d+\s+additional\s+vector\s+detail\(s\)\s+narrower\s+than\b/i;

export function isVisibleVectorDiagnostic(
  diag: Pick<VectorDiagnosticItem, "kind"> | null | undefined,
): boolean {
  if (!diag) return false;
  return !SUPPRESSED_VECTOR_DIAGNOSTIC_KINDS.has(diag.kind);
}

export function filterVisibleVectorDiagnostics<T extends Pick<VectorDiagnosticItem, "kind">>(
  diagnostics: readonly T[] | null | undefined,
): T[] {
  if (!diagnostics || diagnostics.length === 0) return [];
  return diagnostics.filter((item) => isVisibleVectorDiagnostic(item));
}

export function filterVisiblePreviewWarnings(
  warnings: readonly string[] | null | undefined,
  visibleDiagnostics?: readonly Pick<VectorDiagnosticItem, "kind">[],
): string[] {
  if (!warnings || warnings.length === 0) return [];
  const hasVisibleDiagnostics = (visibleDiagnostics?.length ?? 0) > 0;
  return warnings.filter((warning) => {
    const trimmed = warning.trim();
    if (SUPPRESSED_VECTOR_WARNING_RE.test(trimmed)) return false;
    if (!hasVisibleDiagnostics && VECTOR_OVERFLOW_WARNING_RE.test(trimmed)) return false;
    return true;
  });
}

import type { FieldPaths, Provider } from './schema'
import type { Fingerprint } from './fingerprint'
import type { ProviderParser } from './schema'

// The drift detector. `baseline` persists a provider's shape memory +
// provenance contract; `check` diffs one payload against it and ranks
// findings. Severity policy (pinned — the demo depends on it):
//
//   HIGH   provenance-missing | provenance-null
//          A path some generation's parser reads a field from is missing or
//          null in the payload, AND its baseline presenceRate >= 0.9. This is
//          the silent-zero bug. Findings name the field AND the path.
//          (The rate guard keeps legitimately-flaky paths — e.g. request.*
//          absent in SSE-only captures — from crying wolf.)
//   MEDIUM path-vanished       baseline presenceRate >= 0.9, absent in payload,
//                              not a provenance path (those are HIGH).
//   MEDIUM type-changed        path present in both, observed type disjoint
//                              from baseline type set.
//   LOW    path-new            in payload, not in baseline.
//
// A payload path is "missing" per jsonpath.isMissing (undefined or empty [*]
// fan-out); "null" when present and every matched value is null.

export const PRESENCE_THRESHOLD = 0.9

export type Baseline = {
  provider: Provider
  createdAt: string
  fixtureCount: number
  fingerprint: Fingerprint
  /** generation -> (canonical field -> JSON path), from each parser's `paths`. */
  provenance: Record<string, FieldPaths>
}

export type Severity = 'high' | 'medium' | 'low'

export type Finding = {
  severity: Severity
  kind: 'provenance-missing' | 'provenance-null' | 'path-vanished' | 'type-changed' | 'path-new'
  path: string
  /** Canonical field fed by this path (provenance findings only). */
  field?: string
  /** Format generation whose provenance broke (provenance findings only). */
  generation?: string
  detail: string
}

/** Assemble a Baseline from a provider's fixture records + registered parsers.
 *  `createdAt` is injected by the caller (CLI) so this stays pure. */
export function buildBaseline(
  provider: Provider,
  records: unknown[],
  parsers: ProviderParser[],
  createdAt: string,
): Baseline {
  throw new Error('not implemented: buildBaseline')
}

/** Diff one payload against a baseline. Sorted high -> low, then by path. */
export function diffAgainstBaseline(baseline: Baseline, payload: unknown): Finding[] {
  throw new Error('not implemented: diffAgainstBaseline')
}

/** Human-readable report, one line per finding, severity-tagged. */
export function renderFindings(findings: Finding[]): string {
  throw new Error('not implemented: renderFindings')
}

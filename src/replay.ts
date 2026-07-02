import type { CanonicalEvent, Provider, ProviderParser } from './schema'

// Replay harness: every registered parser over every committed fixture,
// classification included — the regression net that keeps parser A's changes
// from silently altering parser B's output (enforced by per-fixture snapshot
// files in test/replay.test.ts).

export type FixtureRef = {
  provider: Provider
  /** Path relative to the fixtures dir, e.g. "chatgpt/web-chat-v1.json". */
  file: string
  payload: unknown
}

/**
 * Load every fixture under `dir` (default "fixtures"): subdirectory name is
 * the provider; *.json parses directly; *.sse.txt goes through
 * sse.loadSseFixture. Sorted by file for determinism. *.v2.json files
 * produced by `mutate` are fixtures like any other — do not special-case.
 */
export function loadFixtures(dir?: string): FixtureRef[] {
  throw new Error('not implemented: loadFixtures')
}

export type ReplayRow = {
  provider: Provider
  file: string
  /** Generation the payload classified as; null when classification failed. */
  generation: string | null
  /**
   * complete: parsed, provenance covers every path key of the parser
   * partial:  parsed, some expected fields missing from provenance
   * failed:   no parser classified, or parse threw
   */
  status: 'complete' | 'partial' | 'failed'
  /** Expected fields (parser.paths keys) with no provenance entry. */
  missingFields: string[]
  event: CanonicalEvent | null
  /** Present when status is "failed". */
  error?: string
}

/** Classify + parse every fixture. Never throws; failures become rows. */
export function replayAll(parsers: ProviderParser[], fixtures: FixtureRef[]): ReplayRow[] {
  throw new Error('not implemented: replayAll')
}

/**
 * Per-provider coverage report, e.g.
 *   chatgpt  3 fixtures: 2 complete, 1 partial (web-chat-v1.sse.txt: promptChars)
 *   claude   no fixtures
 * Providers with no fixtures are listed as "no fixtures" (see PROVIDERS).
 */
export function renderCoverageReport(rows: ReplayRow[]): string {
  throw new Error('not implemented: renderCoverageReport')
}

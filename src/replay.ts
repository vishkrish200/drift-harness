import { readFileSync, readdirSync, existsSync } from 'fs'
import { join } from 'path'
import type { CanonicalEvent, Provider, ProviderParser } from './schema'
import { PROVIDERS } from './schema'
import { classify } from './dispatch'
import { loadSseFixture } from './sse'
import { loadBatchexecuteFixture } from './batchexecute'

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
  const fixtureDir = dir ?? 'fixtures'
  if (!existsSync(fixtureDir)) {
    return []
  }

  const results: FixtureRef[] = []

  for (const provider of PROVIDERS) {
    const providerDir = join(fixtureDir, provider)
    if (!existsSync(providerDir)) {
      continue
    }

    const entries = readdirSync(providerDir)
    for (const entry of entries) {
      let payload: unknown

      // *.v2.json are transient `mutate` drift artifacts (a payload deliberately
      // broken for the `check` demo), not corpus fixtures — never replay them.
      if (entry.endsWith('.v2.json')) continue

      if (entry.endsWith('.json')) {
        const filePath = join(providerDir, entry)
        const content = readFileSync(filePath, 'utf8')
        payload = JSON.parse(content)
      } else if (entry.endsWith('.sse.txt')) {
        const filePath = join(providerDir, entry)
        const content = readFileSync(filePath, 'utf8')
        payload = loadSseFixture(content)
      } else if (entry.endsWith('.batchexecute.txt')) {
        const filePath = join(providerDir, entry)
        const content = readFileSync(filePath, 'utf8')
        payload = loadBatchexecuteFixture(content)
      } else {
        // Ignore all other files (.gitkeep, etc.)
        continue
      }

      results.push({
        provider,
        file: `${provider}/${entry}`,
        payload,
      })
    }
  }

  // Sort by file for determinism
  results.sort((a, b) => a.file.localeCompare(b.file))

  return results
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
  const rows: ReplayRow[] = []

  for (const fixture of fixtures) {
    // Find parsers for this provider
    const candidates = parsers.filter((p) => p.provider === fixture.provider)

    // Classify the payload
    const classification = classify(fixture.payload, candidates)

    if (classification.parser === null) {
      // No parser matched
      rows.push({
        provider: fixture.provider,
        file: fixture.file,
        generation: null,
        status: 'failed',
        missingFields: [],
        event: null,
        error: classification.reason,
      })
      continue
    }

    const parser = classification.parser

    // Try to parse
    let event: CanonicalEvent
    try {
      event = parser.parse(fixture.payload)
    } catch (error) {
      rows.push({
        provider: fixture.provider,
        file: fixture.file,
        generation: parser.generation,
        status: 'failed',
        missingFields: [],
        event: null,
        error: error instanceof Error ? error.message : String(error),
      })
      continue
    }

    // Determine missing fields
    const missingFields = Object.keys(parser.paths).filter((k) => !(k in event.provenance))

    rows.push({
      provider: fixture.provider,
      file: fixture.file,
      generation: parser.generation,
      status: missingFields.length === 0 ? 'complete' : 'partial',
      missingFields,
      event,
    })
  }

  return rows
}

/**
 * Per-provider coverage report, e.g.
 *   chatgpt  3 fixtures: 2 complete, 1 partial (web-chat-v1.sse.txt: promptChars)
 *   claude   no fixtures
 * Providers with no fixtures are listed as "no fixtures" (see PROVIDERS).
 */
export function renderCoverageReport(rows: ReplayRow[]): string {
  const lines: string[] = []

  for (const provider of PROVIDERS) {
    const providerRows = rows.filter((r) => r.provider === provider)

    if (providerRows.length === 0) {
      lines.push(`${provider}  no fixtures`)
      continue
    }

    // Count statuses
    const complete = providerRows.filter((r) => r.status === 'complete').length
    const partial = providerRows.filter((r) => r.status === 'partial').length
    const failed = providerRows.filter((r) => r.status === 'failed').length

    // Build the summary line
    const counts: string[] = []
    if (complete > 0) counts.push(`${complete} complete`)
    if (partial > 0) counts.push(`${partial} partial`)
    if (failed > 0) counts.push(`${failed} failed`)

    const countStr = counts.join(', ')
    const summary =
      providerRows.length === 1
        ? `${provider}  1 fixture: ${countStr}`
        : `${provider}  ${providerRows.length} fixtures: ${countStr}`

    lines.push(summary)

    // Add detail lines for non-complete rows
    for (const row of providerRows) {
      if (row.status === 'complete') {
        continue
      }

      if (row.status === 'partial') {
        const missingStr = row.missingFields.join(', ')
        lines.push(`  ${row.file} [${row.generation}] partial — missing: ${missingStr}`)
      } else if (row.status === 'failed') {
        const reason = row.generation ? row.generation : 'unclassified'
        lines.push(`  ${row.file} failed — ${row.error}`)
      }
    }
  }

  return lines.join('\n')
}

import type { FieldPaths, Provider } from './schema'
import { fingerprintRecords, type Fingerprint } from './fingerprint'
import type { ProviderParser } from './schema'
import { getAtPath, isMissing } from './jsonpath'
import { classify } from './dispatch'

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

/** One generation's isolated shape memory + provenance contract. Isolating by
 *  generation is what lets `check` catch drift in a provider that emits several
 *  formats at once (e.g. claude conversation vs stream): a path load-bearing in
 *  one format isn't diluted to below-threshold by the others that never carry
 *  it. */
export type GenerationBaseline = {
  fixtureCount: number
  fingerprint: Fingerprint
  paths: FieldPaths
}

export type Baseline = {
  provider: Provider
  createdAt: string
  fixtureCount: number
  fingerprint: Fingerprint
  /** generation -> (canonical field -> JSON path), from each parser's `paths`. */
  provenance: Record<string, FieldPaths>
  /** generation -> that generation's own baseline, for targeted `check`. */
  byGeneration: Record<string, GenerationBaseline>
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
  const provenance: Record<string, FieldPaths> = {}
  for (const parser of parsers) {
    provenance[parser.generation] = parser.paths
  }

  // Group records by the generation they classify as, so each generation gets
  // its own undiluted fingerprint.
  const recordsByGen: Record<string, unknown[]> = {}
  for (const record of records) {
    const c = classify(record, parsers)
    if (!c.parser) continue // unclassifiable: still counts in the provider fingerprint
    ;(recordsByGen[c.parser.generation] ??= []).push(record)
  }
  const byGeneration: Record<string, GenerationBaseline> = {}
  for (const parser of parsers) {
    const genRecords = recordsByGen[parser.generation] ?? []
    byGeneration[parser.generation] = {
      fixtureCount: genRecords.length,
      fingerprint: fingerprintRecords(genRecords),
      paths: parser.paths,
    }
  }

  return {
    provider,
    createdAt,
    fixtureCount: records.length,
    fingerprint: fingerprintRecords(records),
    provenance,
    byGeneration,
  }
}

/** Resolved values a path yielded against a payload, respecting jsonpath's
 *  [*] fan-out semantics: a "[*]" path already returns a flattened array of
 *  matches (per getAtPath); a concrete path returns a single match. Returns
 *  [] when the read is missing (isMissing). */
function matchedValues(path: string, resolved: unknown): unknown[] {
  if (isMissing(resolved)) return []
  if (path.includes('[*]')) return resolved as unknown[]
  return [resolved]
}

function isAllNull(values: unknown[]): boolean {
  return values.length > 0 && values.every((v) => v === null)
}

/** Non-null observed types for a "type1|type2" profile string. */
function nonNullTypes(type: string): Set<string> {
  return new Set(type.split('|').filter((t) => t.length > 0 && t !== 'null'))
}

/** Concrete array indices -> "[*]", matching how fingerprints normalize paths.
 *  Provenance paths may pin an index ($.response[4][0][1][0]); the fingerprint
 *  keys everything positionally-agnostic, so the presence-rate lookup must
 *  normalize before matching or every indexed path reads as rate 0. */
function normalizeIndices(path: string): string {
  return path.replace(/\[\d+\]/g, '[*]')
}

/** Diff one payload against a baseline's whole-provider shape memory. Sorted
 *  high -> low, then by path. Use this when the expected generation is unknown;
 *  use diffAgainstGeneration when the caller can declare it (sharper on
 *  multi-format providers). */
export function diffAgainstBaseline(baseline: Baseline, payload: unknown): Finding[] {
  return diffCore(baseline.fingerprint, baseline.provenance, payload)
}

/**
 * Diff a payload against ONE declared generation's baseline. This is the
 * correct call for drift detection: a drifted payload often no longer
 * classifies as its own generation, so you assert the expected generation
 * rather than letting classification pick a moved target. On multi-format
 * providers it also avoids cross-format dilution of presence rates.
 */
export function diffAgainstGeneration(
  baseline: Baseline,
  generation: string,
  payload: unknown,
): Finding[] {
  const gen = baseline.byGeneration[generation]
  if (!gen) {
    throw new Error(
      `baseline for ${baseline.provider} has no generation "${generation}" ` +
        `(have: ${Object.keys(baseline.byGeneration).join(', ') || 'none'})`,
    )
  }
  return diffCore(gen.fingerprint, { [generation]: gen.paths }, payload)
}

function diffCore(
  fingerprint: Fingerprint,
  provenance: Record<string, FieldPaths>,
  payload: unknown,
): Finding[] {
  const payloadFingerprint = fingerprintRecords([payload])
  const findings: Finding[] = []
  const highPaths = new Set<string>()

  // HIGH: provenance-missing / provenance-null.
  const generations = Object.keys(provenance).sort()
  for (const generation of generations) {
    const fieldPaths = provenance[generation] ?? {}
    const fields = Object.keys(fieldPaths).sort()
    for (const field of fields) {
      const path = fieldPaths[field]
      if (path === undefined) continue
      const baselineProfile = fingerprint.paths[normalizeIndices(path)]
      const presenceRate = baselineProfile?.presenceRate ?? 0
      if (presenceRate < PRESENCE_THRESHOLD) continue

      const resolved = getAtPath(payload, path)
      if (isMissing(resolved)) {
        findings.push({
          severity: 'high',
          kind: 'provenance-missing',
          path,
          field,
          generation,
          detail: `${field} is read from ${path} (${generation}) — path missing from payload`,
        })
        highPaths.add(path)
        continue
      }

      const values = matchedValues(path, resolved)
      if (isAllNull(values)) {
        findings.push({
          severity: 'high',
          kind: 'provenance-null',
          path,
          field,
          generation,
          detail: `${field} is read from ${path} (${generation}) — path is null in payload`,
        })
        highPaths.add(path)
      }
    }
  }

  // MEDIUM: path-vanished.
  const baselinePaths = Object.keys(fingerprint.paths).sort()
  for (const path of baselinePaths) {
    if (highPaths.has(path)) continue
    const baselineProfile = fingerprint.paths[path]
    if (baselineProfile === undefined) continue
    if (baselineProfile.presenceRate < PRESENCE_THRESHOLD) continue
    if (payloadFingerprint.paths[path] !== undefined) continue
    findings.push({
      severity: 'medium',
      kind: 'path-vanished',
      path,
      detail: `${path} was present in >=${Math.round(PRESENCE_THRESHOLD * 100)}% of baseline records but is absent from this payload`,
    })
  }

  // MEDIUM: type-changed.
  for (const path of baselinePaths) {
    const baselineProfile = fingerprint.paths[path]
    const payloadProfile = payloadFingerprint.paths[path]
    if (baselineProfile === undefined || payloadProfile === undefined) continue

    const baseTypes = nonNullTypes(baselineProfile.type)
    const payloadTypes = nonNullTypes(payloadProfile.type)
    if (baseTypes.size === 0 || payloadTypes.size === 0) continue
    const overlaps = [...baseTypes].some((t) => payloadTypes.has(t))
    if (overlaps) continue

    findings.push({
      severity: 'medium',
      kind: 'type-changed',
      path,
      detail: `${path} was "${baselineProfile.type}" in the baseline, now "${payloadProfile.type}"`,
    })
  }

  // LOW: path-new.
  const payloadPaths = Object.keys(payloadFingerprint.paths).sort()
  for (const path of payloadPaths) {
    if (fingerprint.paths[path] !== undefined) continue
    findings.push({
      severity: 'low',
      kind: 'path-new',
      path,
      detail: `${path} appears in this payload but was never observed in the baseline`,
    })
  }

  return sortFindings(findings)
}

const SEVERITY_RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 }

function sortFindings(findings: Finding[]): Finding[] {
  return [...findings].sort((a, b) => {
    const rank = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
    if (rank !== 0) return rank
    return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
  })
}

/** Human-readable report, one line per finding, severity-tagged. */
export function renderFindings(findings: Finding[]): string {
  if (findings.length === 0) return 'no drift detected.'
  return findings
    .map((finding) => {
      const tag = `[${finding.severity.toUpperCase()}]`
      const detail = finding.field ? `${finding.field}: ${finding.detail}` : finding.detail
      return `${tag} ${finding.path} — ${detail}`
    })
    .join('\n')
}

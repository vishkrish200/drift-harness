import type { ProviderParser } from './schema'
import { getAtPath, isMissing } from './jsonpath'

// Format-generation dispatch: given a raw payload, decide which registered
// parser (provider + generation) understands it. Both generations of a
// provider are live at once; classification is structural, not versioned.

export type Classification =
  | { parser: ProviderParser; matchedPaths: string[] }
  | { parser: null; reason: string }

function candidateLabel(candidate: ProviderParser): string {
  return `${candidate.provider}/${candidate.generation}`
}

/**
 * Which of a candidate's fingerprintPaths resolve to a present value in the
 * payload, in fingerprintPaths order.
 */
function matchedFingerprintPaths(payload: unknown, candidate: ProviderParser): string[] {
  return candidate.fingerprintPaths.filter((path) => !isMissing(getAtPath(payload, path)))
}

/**
 * Rule (pinned):
 * - A candidate matches when EVERY entry in its fingerprintPaths resolves to
 *   a present value (per jsonpath.isMissing) in the payload.
 * - Among matches, most fingerprintPaths wins (more specific beats generic);
 *   ties break to the lexicographically LATER generation ("v2" over "v1").
 * - No match -> { parser: null, reason } naming the closest miss.
 */
export function classify(payload: unknown, candidates: ProviderParser[]): Classification {
  if (candidates.length === 0) {
    return { parser: null, reason: 'no candidates registered' }
  }

  let best: { candidate: ProviderParser; matched: string[] } | undefined

  for (const candidate of candidates) {
    const matched = matchedFingerprintPaths(payload, candidate)
    const isFullMatch = matched.length === candidate.fingerprintPaths.length
    if (!isFullMatch) continue

    if (
      best === undefined ||
      matched.length > best.matched.length ||
      (matched.length === best.matched.length && candidate.generation > best.candidate.generation)
    ) {
      best = { candidate, matched }
    }
  }

  if (best !== undefined) {
    return { parser: best.candidate, matchedPaths: best.matched }
  }

  // No full match: report the closest candidate — most fingerprintPaths
  // matched — and the first specific path that failed for it. Ties break the
  // same way as the match case, for determinism.
  let closest: { candidate: ProviderParser; matched: string[] } | undefined
  for (const candidate of candidates) {
    const matched = matchedFingerprintPaths(payload, candidate)
    if (
      closest === undefined ||
      matched.length > closest.matched.length ||
      (matched.length === closest.matched.length &&
        candidate.generation > closest.candidate.generation)
    ) {
      closest = { candidate, matched }
    }
  }

  // closest is guaranteed defined: candidates is non-empty at this point.
  const { candidate, matched } = closest as { candidate: ProviderParser; matched: string[] }
  const matchedSet = new Set(matched)
  const failedPath = candidate.fingerprintPaths.find((path) => !matchedSet.has(path))

  return {
    parser: null,
    reason: `closest: ${candidateLabel(candidate)} — missing ${failedPath}`,
  }
}

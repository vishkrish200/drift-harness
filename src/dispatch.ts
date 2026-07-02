import type { ProviderParser } from './schema'

// Format-generation dispatch: given a raw payload, decide which registered
// parser (provider + generation) understands it. Both generations of a
// provider are live at once; classification is structural, not versioned.

export type Classification =
  | { parser: ProviderParser; matchedPaths: string[] }
  | { parser: null; reason: string }

/**
 * Rule (pinned):
 * - A candidate matches when EVERY entry in its fingerprintPaths resolves to
 *   a present value (per jsonpath.isMissing) in the payload.
 * - Among matches, most fingerprintPaths wins (more specific beats generic);
 *   ties break to the lexicographically LATER generation ("v2" over "v1").
 * - No match -> { parser: null, reason } naming the closest miss.
 */
export function classify(payload: unknown, candidates: ProviderParser[]): Classification {
  throw new Error('not implemented: classify')
}

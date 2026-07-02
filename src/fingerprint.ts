// Structural fingerprint of a payload corpus: every path that occurs, with
// its observed types and presence/null rates. This is the "shape memory" that
// `baseline` persists and `check` diffs against.

/** Per normalized path, aggregated across all records. */
export type PathProfile = {
  /** Observed value types, sorted, joined with "|": "number", "string|null",
   *  "object", "array". null is its own type; arrays are "array"; everything
   *  else is `typeof`. */
  type: string
  /** Fraction of records in which the path resolved to >=1 value. */
  presenceRate: number
  /** Fraction of records in which the path was present AND every matched
   *  value was null. */
  nullRate: number
}

export type Fingerprint = {
  sampleCount: number
  paths: Record<string, PathProfile>
}

/**
 * Enumerate every path in one record, array indices normalized to "[*]"
 * (structural, not positional), collecting matched values per path.
 * Record intermediate object/array nodes too, not just leaves — a vanished
 * object (e.g. metadata.usage) must be detectable as a vanished path.
 * Paths use the dollar-dot syntax from jsonpath.ts ("$.a.b[*].c").
 */
export function walkPaths(record: unknown): Map<string, unknown[]> {
  throw new Error('not implemented: walkPaths')
}

/** Aggregate walkPaths over a corpus into a Fingerprint. Deterministic:
 *  paths object sorted by key. */
export function fingerprintRecords(records: unknown[]): Fingerprint {
  throw new Error('not implemented: fingerprintRecords')
}

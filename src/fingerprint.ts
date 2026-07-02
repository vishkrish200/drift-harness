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

/** null -> "null", arrays -> "array", else `typeof`. */
function valueType(value: unknown): string {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  return typeof value
}

/**
 * Enumerate every path in one record, array indices normalized to "[*]"
 * (structural, not positional), collecting matched values per path.
 * Record intermediate object/array nodes too, not just leaves — a vanished
 * object (e.g. metadata.usage) must be detectable as a vanished path.
 * Paths use the dollar-dot syntax from jsonpath.ts ("$.a.b[*].c").
 */
export function walkPaths(record: unknown): Map<string, unknown[]> {
  const paths = new Map<string, unknown[]>()

  function record_(path: string, value: unknown): void {
    const existing = paths.get(path)
    if (existing) existing.push(value)
    else paths.set(path, [value])
  }

  function walk(path: string | undefined, value: unknown): void {
    if (path !== undefined) record_(path, value)

    if (Array.isArray(value)) {
      const childPath = `${path ?? '$'}[*]`
      for (const el of value) walk(childPath, el)
      return
    }

    if (value !== null && typeof value === 'object') {
      for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
        const childPath = path === undefined ? `$.${key}` : `${path}.${key}`
        walk(childPath, child)
      }
    }
  }

  walk(undefined, record)
  return paths
}

/** Aggregate walkPaths over a corpus into a Fingerprint. Deterministic:
 *  paths object sorted by key. */
export function fingerprintRecords(records: unknown[]): Fingerprint {
  const total = records.length
  // path -> per-record aggregates
  const presentCount = new Map<string, number>()
  const allNullCount = new Map<string, number>()
  const types = new Map<string, Set<string>>()

  for (const record of records) {
    const walked = walkPaths(record)
    for (const [path, values] of walked) {
      if (values.length === 0) continue

      presentCount.set(path, (presentCount.get(path) ?? 0) + 1)

      let typeSet = types.get(path)
      if (!typeSet) {
        typeSet = new Set<string>()
        types.set(path, typeSet)
      }
      let allNull = true
      for (const value of values) {
        typeSet.add(valueType(value))
        if (value !== null) allNull = false
      }
      if (allNull) allNullCount.set(path, (allNullCount.get(path) ?? 0) + 1)
    }
  }

  const paths: Record<string, PathProfile> = {}
  const sortedPaths = [...presentCount.keys()].sort()
  for (const path of sortedPaths) {
    const typeSet = types.get(path) ?? new Set<string>()
    paths[path] = {
      type: [...typeSet].sort().join('|'),
      presenceRate: total === 0 ? 0 : (presentCount.get(path) ?? 0) / total,
      nullRate: total === 0 ? 0 : (allNullCount.get(path) ?? 0) / total,
    }
  }

  return { sampleCount: records.length, paths }
}

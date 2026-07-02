// Dollar-dot JSON paths: "$.a.b[0].c", with "[*]" fanning out over every
// element. The one shared primitive: parsers read provenance paths with it,
// the fingerprinter enumerates payloads into it, drift checks baseline paths
// through it. Keep semantics here; everything else imports them.

export type Segment = string | number | '*'

/** "$.a.b[*].c[0]" -> ['a', 'b', '*', 'c', 0]. Throws on malformed paths. */
export function parsePath(path: string): Segment[] {
  if (!path.startsWith('$')) throw new Error(`path must start with $: ${path}`)
  const segments: Segment[] = []
  const re = /\.([^.[\]]+)|\[(\*|\d+)\]/g
  let consumed = 1
  for (let m = re.exec(path); m !== null; m = re.exec(path)) {
    if (m.index !== consumed) throw new Error(`malformed path: ${path}`)
    consumed = m.index + m[0].length
    if (m[1] !== undefined) segments.push(m[1])
    else segments.push(m[2] === '*' ? '*' : Number(m[2]))
  }
  if (consumed !== path.length) throw new Error(`malformed path: ${path}`)
  return segments
}

/**
 * Resolve a path against a value.
 * - Concrete segments ("a", 0) return undefined when absent.
 * - "[*]" fans out: the result is a flattened array of every match at that
 *   point; an empty array means nothing matched.
 */
export function getAtPath(obj: unknown, path: string): unknown {
  return resolve(obj, parsePath(path))
}

function resolve(value: unknown, segments: Segment[]): unknown {
  if (segments.length === 0) return value
  const [head, ...rest] = segments as [Segment, ...Segment[]]
  if (head === '*') {
    if (!Array.isArray(value)) return undefined
    return value.flatMap((el) => {
      const r = resolve(el, rest)
      if (r === undefined) return []
      // Flatten nested [*] fan-outs into one flat match list.
      return rest.includes('*') && Array.isArray(r) ? r : [r]
    })
  }
  if (typeof head === 'number') {
    if (!Array.isArray(value)) return undefined
    return resolve(value[head], rest)
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return resolve((value as Record<string, unknown>)[head], rest)
}

/** True when a read found nothing: undefined, or an empty [*] fan-out. */
export function isMissing(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.length === 0)
}

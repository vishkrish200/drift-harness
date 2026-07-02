// Some fixtures are captured as token-by-token SSE streams (.sse.txt).
// Reassemble them into ONE record before parsing — parsers never see deltas.

/**
 * Split an SSE stream into JSON frames:
 * - Only `data: ` lines matter; ignore `event:`, `id:`, comments (`:`), blanks.
 * - Skip the `[DONE]` sentinel and any non-JSON data line.
 */
export function parseSseStream(text: string): unknown[] {
  const frames: unknown[] = []
  for (const line of text.split('\n')) {
    if (!line.startsWith('data:')) continue
    const data = line.slice('data:'.length).trim()
    if (data === '' || data === '[DONE]') continue
    try {
      frames.push(JSON.parse(data))
    } catch {
      // Non-JSON data line — skip.
    }
  }
  return frames
}

/**
 * Deep-merge frames in stream order into a single record. Later frames win on
 * conflicts; objects merge recursively; arrays and scalars replace wholesale.
 * (ChatGPT-style streams send growing message snapshots, so this equals the
 * final complete frame while staying provider-agnostic.)
 */
export function reassemble(frames: unknown[]): unknown {
  return frames.reduce((acc, frame) => deepMerge(acc, frame), undefined as unknown)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function deepMerge(base: unknown, next: unknown): unknown {
  if (isPlainObject(base) && isPlainObject(next)) {
    const merged: Record<string, unknown> = { ...base }
    for (const key of Object.keys(next)) {
      merged[key] = deepMerge(base[key], next[key])
    }
    return merged
  }
  // Arrays and scalars (and any type mismatch) replace wholesale.
  return next
}

/**
 * Capture-envelope convention: an SSE capture carries only the response
 * stream, so the loadable record is `{ response: reassemble(frames) }`.
 */
export function loadSseFixture(text: string): unknown {
  return { response: reassemble(parseSseStream(text)) }
}

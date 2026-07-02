// Some fixtures are captured as token-by-token SSE streams (.sse.txt).
// Reassemble them into ONE record before parsing — parsers never see deltas.

/**
 * Split an SSE stream into JSON frames:
 * - Only `data: ` lines matter; ignore `event:`, `id:`, comments (`:`), blanks.
 * - Skip the `[DONE]` sentinel and any non-JSON data line.
 */
export function parseSseStream(text: string): unknown[] {
  throw new Error('not implemented: parseSseStream')
}

/**
 * Deep-merge frames in stream order into a single record. Later frames win on
 * conflicts; objects merge recursively; arrays and scalars replace wholesale.
 * (ChatGPT-style streams send growing message snapshots, so this equals the
 * final complete frame while staying provider-agnostic.)
 */
export function reassemble(frames: unknown[]): unknown {
  throw new Error('not implemented: reassemble')
}

/**
 * Capture-envelope convention: an SSE capture carries only the response
 * stream, so the loadable record is `{ response: reassemble(frames) }`.
 */
export function loadSseFixture(text: string): unknown {
  throw new Error('not implemented: loadSseFixture')
}

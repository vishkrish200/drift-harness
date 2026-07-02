// Gemini web ships its generation over Google's `batchexecute` wire format:
// a `)]}'` anti-hijack prefix, then repeating <byte-length> / JSON-chunk pairs.
// Each chunk is `[["wrb.fr", rpcid, "<stringified inner JSON>", ...], ...]`, and
// the inner JSON is a positional array (no field names) whose response text
// grows across progressive snapshots. Reassemble to one record before parsing —
// the gemini parser never sees the chunked stream, same contract as sse.ts.

/** Strip the prefix and parse each length-delimited chunk. Lengths are advisory
 *  here — we JSON.parse greedily, so a sanitized fixture with stale byte counts
 *  still decodes. */
export function parseBatchexecute(text: string): unknown[] {
  const body = text.replace(/^\s*\)\s*\]\s*\}'\s*/, '')
  const chunks: unknown[] = []
  let buf: string[] = []
  for (const line of body.split('\n')) {
    if (buf.length === 0 && /^\d+$/.test(line.trim())) continue // length marker
    buf.push(line)
    const joined = buf.join('\n').trim()
    if (!joined) { buf = []; continue }
    try {
      chunks.push(JSON.parse(joined))
      buf = []
    } catch {
      // partial chunk — keep accumulating until it parses
    }
  }
  return chunks
}

/** Pull every wrb.fr inner payload (its 3rd element is itself JSON). */
export function extractWrbFr(chunks: unknown[]): unknown[] {
  const out: unknown[] = []
  for (const chunk of chunks) {
    if (!Array.isArray(chunk)) continue
    for (const row of chunk) {
      if (!Array.isArray(row) || row[0] !== 'wrb.fr' || typeof row[2] !== 'string') continue
      try { out.push(JSON.parse(row[2])) } catch { /* skip non-JSON payload */ }
    }
  }
  return out
}

/**
 * Reassemble a batchexecute stream to `{ response: <final snapshot> }`.
 * ponytail: gemini streams progressive full snapshots, so "most complete wins"
 * = the wrb.fr payload with the longest serialization. If per-frame delta
 * merging is ever needed, upgrade here — no parser change required.
 */
export function loadBatchexecuteFixture(text: string): unknown {
  const payloads = extractWrbFr(parseBatchexecute(text))
  let best: unknown = null
  let bestLen = -1
  for (const p of payloads) {
    const len = JSON.stringify(p).length
    if (len > bestLen) { best = p; bestLen = len }
  }
  return { response: best }
}

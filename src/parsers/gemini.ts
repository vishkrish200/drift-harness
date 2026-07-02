import { createHash } from 'node:crypto'
import { CanonicalEventSchema } from '../schema'
import type { CanonicalEvent, FieldPaths, ProviderParser } from '../schema'
import { getAtPath, isMissing } from '../jsonpath'

// ---------------------------------------------------------------------------
// Gemini web capture — the `batchexecute` StreamGenerate RPC.
//
// The raw wire format (a )]}'-prefixed, length-delimited chunk stream of
// stringified-JSON-in-JSON) is reassembled by batchexecute.loadBatchexecuteFixture
// into { response: <final snapshot> }, where <final snapshot> is a POSITIONAL
// ARRAY with no field names:
//   response[1]       = [conversationId "c_...", responseId "r_..."]
//   response[4][0][0] = candidate id "rc_..."
//   response[4][0][1][0] = the model's reply text (markdown)
//
// This is the most drift-prone shape of the three providers, and the best
// argument for provenance-based detection: nothing in the payload is
// self-describing, so a positional shift (Google reindexes an array) moves a
// field with zero surface signal. The recorded provenance path is the only
// thing that turns "[4][0][1][0] now reads null" into a named alert.
//
// Like claude.ai web, gemini web carries NO token usage and NO model id in the
// response — so this parser declares neither a usage.* path nor a model path.
// usage is always null with no usage provenance (the truthful "never had it"
// case), and model defaults to "unknown". Nor does the stream carry the request
// or a timestamp, so there is no promptChars/ts path either — every one of
// those absences is a permanent structural fact of the format, not drift.
// ---------------------------------------------------------------------------

export const GEMINI_WEB_PATHS: FieldPaths = {
  'dedupKey.responseId': '$.response[1][1]',
  responseChars: '$.response[4][0][1][0]',
}

const EPOCH_ISO = '1970-01-01T00:00:00.000Z'

function parseGeminiWeb(paths: FieldPaths, generation: string, payload: unknown): CanonicalEvent {
  const provenance: Record<string, string> = {}

  const read = (field: string): unknown => {
    const path = paths[field]
    if (path === undefined) return undefined
    const value = getAtPath(payload, path)
    if (!isMissing(value)) provenance[field] = path
    return value
  }

  // --- dedupKey -----------------------------------------------------------
  const responseId = read('dedupKey.responseId')
  let dedupKey: string
  if (isMissing(responseId)) {
    delete provenance['dedupKey.responseId']
    dedupKey = createHash('sha256').update(JSON.stringify(payload)).digest('hex')
  } else {
    dedupKey = createHash('sha256').update(`gemini:${String(responseId)}`).digest('hex')
  }

  // --- responseChars ------------------------------------------------------
  const rawResponse = read('responseChars')
  const responseChars = typeof rawResponse === 'string' ? rawResponse.length : 0
  if (typeof rawResponse !== 'string') delete provenance.responseChars

  const event: CanonicalEvent = {
    dedupKey,
    provider: 'gemini',
    surface: 'web',
    formatGeneration: generation,
    // No timestamp, model id, or prompt travels in the response stream.
    ts: EPOCH_ISO,
    model: 'unknown',
    promptChars: 0,
    responseChars,
    usage: null,
    provenance,
  }

  return CanonicalEventSchema.parse(event)
}

export const geminiWeb: ProviderParser = {
  provider: 'gemini',
  surface: 'web',
  generation: 'v1',
  paths: GEMINI_WEB_PATHS,
  // Positional-array response distinguishes gemini from chatgpt/claude, whose
  // responses are objects (so $.response[1] / $.response[4][0][1] are missing).
  fingerprintPaths: ['$.response[1][1]', '$.response[4][0][1]'],
  parse(payload: unknown): CanonicalEvent {
    return parseGeminiWeb(GEMINI_WEB_PATHS, 'v1', payload)
  },
}

export const geminiParsers: ProviderParser[] = [geminiWeb]

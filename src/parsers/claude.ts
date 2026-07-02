import { createHash } from 'node:crypto'
import { CanonicalEventSchema } from '../schema'
import type { CanonicalEvent, FieldPaths, ProviderParser } from '../schema'
import { getAtPath, isMissing } from '../jsonpath'

// ---------------------------------------------------------------------------
// Claude.ai web captures — TWO concurrently-live formats (not versions):
//
// 1. v1-conversation: the conversation GET JSON.
//    { "request": { "prompt": "...", "model": "...", ... },
//      "response": { "uuid", "model", "updated_at",
//                     "current_leaf_message_uuid",
//                     "chat_messages": [
//                       { "uuid", "sender": "human"|"assistant",
//                         "content": [{ "type":"text", "text":"...", ... }] },
//                       ...
//                     ] } }
//
// 2. v1-stream: the completion SSE stream, reassembled by
//    sse.assembleClaudeStream into an at-rest message shape:
//    { "response": { "message": { "uuid", "model", "stop_reason",
//                                  "content": [{ "type":"text", "text":"...",
//                                                "start_timestamp", ... }] } } }
//
// These are separate parsers with distinct generation strings ("v1-conversation"
// vs "v1-stream") so baseline provenance maps don't collide — they are not a
// v1/v2 vendor-refresh pair, they're two payload shapes the same product emits
// at the same time (page load vs live completion).
//
// KEY FACT: claude.ai web payloads carry NO token usage anywhere in either
// format. Neither parser declares any usage.* path in `paths`, so usage is
// ALWAYS null and provenance NEVER contains a usage.* entry. This is the
// truthful "never had it" case — distinct from chatgpt's "had it, then a
// vendor mutation moved/renamed it" story.
//
// Both formats carry the assistant message uuid (conversation:
// current_leaf_message_uuid / chat_messages[].uuid; stream: message.uuid), so
// both derive dedupKey from that uuid alone. The SAME captured exchange, seen
// through EITHER format, dedupes to the SAME key — that's the point of using
// only the shared identifier rather than a per-format composite.
//
// Mutually exclusive fingerprints: the conversation response has no
// `.message` key; the stream record has no `.chat_messages` key; chatgpt
// payloads have neither `$.response.model` nor `$.response.message.model`.
// ---------------------------------------------------------------------------

export const CLAUDE_WEB_CONVERSATION_PATHS: FieldPaths = {
  'dedupKey.messageUuid': '$.response.current_leaf_message_uuid',
  ts: '$.response.updated_at',
  model: '$.response.model',
  promptChars: '$.request.prompt',
  // Concrete [1] index reads the single-exchange fixture's assistant turn;
  // multi-turn conversations need sender-aware iteration — upgrade when a
  // multi-turn fixture lands.
  responseChars: '$.response.chat_messages[1].content[*].text',
}

export const CLAUDE_WEB_STREAM_PATHS: FieldPaths = {
  'dedupKey.messageUuid': '$.response.message.uuid',
  ts: '$.response.message.content[0].start_timestamp',
  model: '$.response.message.model',
  responseChars: '$.response.message.content[*].text',
  // No promptChars: the stream format structurally never carries the
  // request, so its absence is not "partial" the way chatgpt's
  // sometimes-present request is — it's a permanent structural fact of this
  // format.
}

const EPOCH_ISO = '1970-01-01T00:00:00.000Z'

/** Sum of string lengths in a [*] fan-out result, ignoring non-string elements. */
function sumStringLengths(value: unknown): number {
  if (!Array.isArray(value)) return 0
  return value.reduce((total: number, el) => (typeof el === 'string' ? total + el.length : total), 0)
}

/**
 * parse() contract (both generations; implement once, parameterized by
 * paths and surface-specific promptChars handling) — mirrors
 * chatgpt.ts's parseChatgptWeb lenient contract:
 * - Read every entry in `paths` via getAtPath; resolved reads land in the
 *   event AND in provenance; missing reads (isMissing) take defaults and are
 *   omitted from provenance. "Resolved but wrong shape" also deletes the
 *   provenance entry.
 * - dedupKey = sha256 hex of `claude:${assistantMessageUuid}`. If the uuid is
 *   missing, fall back to sha256 of JSON.stringify(payload) and omit the
 *   dedupKey.* provenance entry.
 * - ts: value is ALREADY an ISO string (not epoch seconds) — validate
 *   typeof string, pass through unchanged; wrong shape -> epoch, no
 *   provenance.
 * - promptChars: the conversation path resolves to a plain STRING —
 *   chars = its .length. responseChars: [*] fan-out — sum string lengths
 *   ignoring non-strings. Missing -> 0.
 * - model: missing -> "unknown". usage: hardcoded null, never in provenance.
 * - Validate the result with CanonicalEventSchema.parse before returning.
 * - Pure: no Date.now(), no randomness.
 */
function parseClaudeWeb(paths: FieldPaths, generation: string, payload: unknown): CanonicalEvent {
  const provenance: Record<string, string> = {}

  const read = (field: string): unknown => {
    const path = paths[field]
    if (path === undefined) return undefined
    const value = getAtPath(payload, path)
    if (!isMissing(value)) provenance[field] = path
    return value
  }

  // --- dedupKey -----------------------------------------------------------
  const messageUuid = read('dedupKey.messageUuid')
  let dedupKey: string
  if (isMissing(messageUuid)) {
    delete provenance['dedupKey.messageUuid']
    dedupKey = createHash('sha256').update(JSON.stringify(payload)).digest('hex')
  } else {
    dedupKey = createHash('sha256').update(`claude:${String(messageUuid)}`).digest('hex')
  }

  // --- ts -------------------------------------------------------------------
  const rawTs = read('ts')
  let ts: string
  if (typeof rawTs === 'string') {
    ts = rawTs
  } else {
    delete provenance.ts
    ts = EPOCH_ISO
  }

  // --- model ------------------------------------------------------------
  const rawModel = read('model')
  const model = isMissing(rawModel) ? 'unknown' : String(rawModel)

  // --- promptChars --------------------------------------------------------
  const rawPrompt = read('promptChars')
  let promptChars: number
  if (typeof rawPrompt === 'string') {
    promptChars = rawPrompt.length
  } else {
    if (paths['promptChars'] !== undefined) delete provenance.promptChars
    promptChars = 0
  }

  // --- responseChars --------------------------------------------------------
  const rawResponse = read('responseChars')
  const responseChars = sumStringLengths(rawResponse)

  // --- usage ----------------------------------------------------------------
  // claude.ai web payloads carry no token usage anywhere: always null, never
  // in provenance.
  const usage: CanonicalEvent['usage'] = null

  const event: CanonicalEvent = {
    dedupKey,
    provider: 'claude',
    surface: 'web',
    formatGeneration: generation,
    ts,
    model,
    promptChars,
    responseChars,
    usage,
    provenance,
  }

  return CanonicalEventSchema.parse(event)
}

export const claudeWebConversation: ProviderParser = {
  provider: 'claude',
  surface: 'web',
  generation: 'v1-conversation',
  paths: CLAUDE_WEB_CONVERSATION_PATHS,
  fingerprintPaths: ['$.response.chat_messages', '$.response.uuid', '$.response.model'],
  parse(payload: unknown): CanonicalEvent {
    return parseClaudeWeb(CLAUDE_WEB_CONVERSATION_PATHS, 'v1-conversation', payload)
  },
}

export const claudeWebStream: ProviderParser = {
  provider: 'claude',
  surface: 'web',
  generation: 'v1-stream',
  paths: CLAUDE_WEB_STREAM_PATHS,
  fingerprintPaths: ['$.response.message.uuid', '$.response.message.model'],
  parse(payload: unknown): CanonicalEvent {
    return parseClaudeWeb(CLAUDE_WEB_STREAM_PATHS, 'v1-stream', payload)
  },
}

export const claudeParsers: ProviderParser[] = [claudeWebConversation, claudeWebStream]

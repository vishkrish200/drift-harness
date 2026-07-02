import { createHash } from 'node:crypto'
import { CanonicalEventSchema } from '../schema'
import type { CanonicalEvent, FieldPaths, ProviderParser, Surface } from '../schema'
import { getAtPath, isMissing } from '../jsonpath'

// ---------------------------------------------------------------------------
// ChatGPT captures — envelope convention (one exchange):
//   { "url", "captured_at",
//     "request":  { "action", "model", "messages": [
//                     { "id", "author": {"role":"user"},
//                       "content": {"content_type":"text","parts":["..."]} } ] },
//     "response": { "conversation_id",
//                   "message": { "id", "author": {"role":"assistant"},
//                                "create_time": <epoch seconds float>,
//                                "content": {"content_type":"text","parts":["..."]},
//                                "metadata": { "model_slug", "usage"? },
//                                "status" } } }
//
// THREE generations live at once, and they tell the whole story:
//
//  api/v1   — the server API surface (api.openai.com): usage present at
//             metadata.usage.{input_tokens,output_tokens}. This is the payload
//             a cost pipeline actually parses. (Committed fixture: api-chat-v1.*)
//  api/v2   — the vendor's next refresh of that surface: usage moved three
//             levels deeper into metadata.client_telemetry.aggregate.tokens.usage
//             and renamed to {prompt_tokens,completion_tokens}. `mutate`
//             fabricates this from api/v1; the naive api/v1 parser then reads
//             usage: null and exits 0 — the silent-zero bug.
//  web/v1   — a REAL captured chatgpt.com web payload. Finding: the web surface
//             no longer exposes token usage AT ALL. So this parser declares no
//             usage path — usage is a truthful null, the "never had it" case —
//             which is exactly how we keep it distinct from api/v2's "had it,
//             lost it". (Committed fixture: web-chat-v1.json)
//
// Mutual exclusivity for dispatch: api/v1 requires metadata.usage; api/v2
// requires metadata.client_telemetry; web/v1 requires only content.parts +
// model_slug. A payload carrying usage matches api/v1 (3 markers) over web/v1
// (2), so most-markers-wins routes it correctly; a payload without usage or
// telemetry matches only web/v1.
// ---------------------------------------------------------------------------

const CHATGPT_BASE_PATHS: FieldPaths = {
  'dedupKey.conversationId': '$.response.conversation_id',
  'dedupKey.messageId': '$.response.message.id',
  ts: '$.response.message.create_time',
  model: '$.response.message.metadata.model_slug',
  promptChars: '$.request.messages[*].content.parts[*]',
  responseChars: '$.response.message.content.parts[*]',
}

export const CHATGPT_API_V1_PATHS: FieldPaths = {
  ...CHATGPT_BASE_PATHS,
  'usage.inputTokens': '$.response.message.metadata.usage.input_tokens',
  'usage.outputTokens': '$.response.message.metadata.usage.output_tokens',
}

export const CHATGPT_API_V2_PATHS: FieldPaths = {
  ...CHATGPT_BASE_PATHS,
  'usage.inputTokens':
    '$.response.message.metadata.client_telemetry.aggregate.tokens.usage.prompt_tokens',
  'usage.outputTokens':
    '$.response.message.metadata.client_telemetry.aggregate.tokens.usage.completion_tokens',
}

// Real chatgpt.com web: no usage anywhere. Declaring no usage path is the
// point — usage: null is recorded truth, not a drifted-away field.
export const CHATGPT_WEB_PATHS: FieldPaths = { ...CHATGPT_BASE_PATHS }

const SHARED_FINGERPRINT = [
  '$.response.message.content.parts',
  '$.response.message.metadata.model_slug',
]

const EPOCH_ISO = '1970-01-01T00:00:00.000Z'

/** Sum of string lengths in a [*] fan-out result, ignoring non-string elements. */
function sumStringLengths(value: unknown): number {
  if (!Array.isArray(value)) return 0
  return value.reduce((total: number, el) => (typeof el === 'string' ? total + el.length : total), 0)
}

/**
 * Lenient, path-driven parse shared by every chatgpt generation:
 * - read each entry of `paths`; resolved -> event field + provenance; missing
 *   (isMissing) or wrong-shape -> default + no provenance entry.
 * - usage: null unless BOTH usage.* paths are declared AND resolve to numbers.
 *   A generation that declares no usage path (web/v1) therefore reports a
 *   truthful null with no usage provenance.
 * - dedupKey = sha256 of `chatgpt:${conversationId}:${messageId}`, else sha256
 *   of the whole payload (and no dedupKey provenance).
 * - ts: epoch SECONDS float -> ISO; missing/non-number -> epoch, no provenance.
 * - chars: summed string lengths over the [*] fan-out; missing -> 0.
 * - model: missing -> "unknown". Pure: no clock, no randomness.
 */
function parseChatgpt(
  paths: FieldPaths,
  generation: string,
  surface: Surface,
  payload: unknown,
): CanonicalEvent {
  const provenance: Record<string, string> = {}

  const read = (field: string): unknown => {
    const path = paths[field]
    if (path === undefined) return undefined
    const value = getAtPath(payload, path)
    if (!isMissing(value)) provenance[field] = path
    return value
  }

  const conversationId = read('dedupKey.conversationId')
  const messageId = read('dedupKey.messageId')
  let dedupKey: string
  if (isMissing(conversationId) || isMissing(messageId)) {
    delete provenance['dedupKey.conversationId']
    delete provenance['dedupKey.messageId']
    dedupKey = createHash('sha256').update(JSON.stringify(payload)).digest('hex')
  } else {
    dedupKey = createHash('sha256')
      .update(`chatgpt:${String(conversationId)}:${String(messageId)}`)
      .digest('hex')
  }

  const rawTs = read('ts')
  let ts: string
  if (typeof rawTs === 'number') {
    ts = new Date(rawTs * 1000).toISOString()
  } else {
    delete provenance.ts
    ts = EPOCH_ISO
  }

  const rawModel = read('model')
  const model = isMissing(rawModel) ? 'unknown' : String(rawModel)

  const promptChars = sumStringLengths(read('promptChars'))
  const responseChars = sumStringLengths(read('responseChars'))

  const rawInputTokens = read('usage.inputTokens')
  const rawOutputTokens = read('usage.outputTokens')
  let usage: CanonicalEvent['usage'] = null
  if (typeof rawInputTokens === 'number' && typeof rawOutputTokens === 'number') {
    usage = { inputTokens: rawInputTokens, outputTokens: rawOutputTokens }
  } else {
    delete provenance['usage.inputTokens']
    delete provenance['usage.outputTokens']
  }

  const event: CanonicalEvent = {
    dedupKey,
    provider: 'chatgpt',
    surface,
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

export const chatgptApiV1: ProviderParser = {
  provider: 'chatgpt',
  surface: 'api',
  generation: 'v1',
  paths: CHATGPT_API_V1_PATHS,
  fingerprintPaths: [...SHARED_FINGERPRINT, '$.response.message.metadata.usage'],
  parse: (payload) => parseChatgpt(CHATGPT_API_V1_PATHS, 'v1', 'api', payload),
}

export const chatgptApiV2: ProviderParser = {
  provider: 'chatgpt',
  surface: 'api',
  generation: 'v2',
  paths: CHATGPT_API_V2_PATHS,
  fingerprintPaths: [...SHARED_FINGERPRINT, '$.response.message.metadata.client_telemetry'],
  parse: (payload) => parseChatgpt(CHATGPT_API_V2_PATHS, 'v2', 'api', payload),
}

export const chatgptWebV1: ProviderParser = {
  provider: 'chatgpt',
  surface: 'web',
  generation: 'web-v1',
  paths: CHATGPT_WEB_PATHS,
  // The web SSE stream doesn't carry model_slug (only the conversation endpoint
  // does), so web/v1 keys off content.parts + conversation_id — present in both
  // the web JSON and the reassembled stream. api/v1/v2 still out-rank it (they
  // add the usage / client_telemetry marker) on a usage-bearing payload.
  fingerprintPaths: ['$.response.message.content.parts', '$.response.conversation_id'],
  parse: (payload) => parseChatgpt(CHATGPT_WEB_PATHS, 'web-v1', 'web', payload),
}

export const chatgptParsers: ProviderParser[] = [chatgptApiV1, chatgptApiV2, chatgptWebV1]

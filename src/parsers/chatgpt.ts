import { createHash } from 'node:crypto'
import { CanonicalEventSchema } from '../schema'
import type { CanonicalEvent, FieldPaths, ProviderParser } from '../schema'
import { getAtPath, isMissing } from '../jsonpath'

// ---------------------------------------------------------------------------
// ChatGPT web capture — fixture envelope convention
//
// A fixture is one captured exchange:
//   {
//     "url": "https://chatgpt.com/backend-api/conversation",
//     "captured_at": "<ISO>",
//     "request":  { "action": "next", "model": "...",
//                   "messages": [{ "id", "author": {"role":"user"},
//                                  "content": {"content_type":"text","parts":["..."]} }] },
//     "response": { "conversation_id": "...",
//                   "message": { "id", "author": {"role":"assistant"},
//                                "create_time": <epoch seconds float>,
//                                "content": {"content_type":"text","parts":["..."]},
//                                "metadata": { "model_slug": "...",
//                                              "usage": {"input_tokens": n, "output_tokens": n} },
//                                "status": "finished_successfully" } }
//   }
//
// SSE captures (.sse.txt) carry only the response stream; after reassembly
// they become { "response": <merged frames> } — no "request", so promptChars
// legitimately degrades to 0 with no provenance entry (a "partial" parse).
//
// v1 -> v2 mutation (the vendor "UI refresh" this repo demonstrates; mutate.ts
// implements it, this file's V2 constants must mirror it exactly):
//   MOVE:   response.message.metadata.usage
//        -> response.message.metadata.client_telemetry.aggregate.tokens.usage
//           (three levels deeper)
//   RENAME: input_tokens -> prompt_tokens, output_tokens -> completion_tokens
// ---------------------------------------------------------------------------

export const CHATGPT_WEB_V1_PATHS: FieldPaths = {
  'dedupKey.conversationId': '$.response.conversation_id',
  'dedupKey.messageId': '$.response.message.id',
  ts: '$.response.message.create_time',
  model: '$.response.message.metadata.model_slug',
  promptChars: '$.request.messages[*].content.parts[*]',
  responseChars: '$.response.message.content.parts[*]',
  'usage.inputTokens': '$.response.message.metadata.usage.input_tokens',
  'usage.outputTokens': '$.response.message.metadata.usage.output_tokens',
}

export const CHATGPT_WEB_V2_PATHS: FieldPaths = {
  ...CHATGPT_WEB_V1_PATHS,
  'usage.inputTokens':
    '$.response.message.metadata.client_telemetry.aggregate.tokens.usage.prompt_tokens',
  'usage.outputTokens':
    '$.response.message.metadata.client_telemetry.aggregate.tokens.usage.completion_tokens',
}

// Mutually exclusive markers: v1 has metadata.usage, v2 has client_telemetry.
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
 * parse() contract (both generations; implement once, parameterized by paths):
 * - Read every entry in `paths` via getAtPath; resolved reads land in the
 *   event AND in provenance; missing reads (isMissing) take defaults and are
 *   omitted from provenance. usage is null unless BOTH token paths resolve
 *   to numbers.
 * - dedupKey = sha256 hex of `chatgpt:${conversationId}:${messageId}`
 *   (node:crypto). If either id is missing, fall back to sha256 of
 *   JSON.stringify(payload) and omit the dedupKey.* provenance entries.
 * - ts: create_time is epoch SECONDS (float) -> ISO string. Missing ->
 *   "1970-01-01T00:00:00.000Z", no provenance.
 * - promptChars/responseChars: sum of string lengths of the [*] fan-out
 *   (ignore non-strings). Missing -> 0, no provenance.
 * - model: missing -> "unknown", no provenance.
 * - Validate the result with CanonicalEventSchema.parse before returning.
 * - Pure: no Date.now(), no randomness.
 */
function parseChatgptWeb(paths: FieldPaths, generation: string, payload: unknown): CanonicalEvent {
  const provenance: Record<string, string> = {}

  const read = (field: string): unknown => {
    const path = paths[field]
    if (path === undefined) return undefined
    const value = getAtPath(payload, path)
    if (!isMissing(value)) provenance[field] = path
    return value
  }

  // --- dedupKey ---------------------------------------------------------
  const conversationId = read('dedupKey.conversationId')
  const messageId = read('dedupKey.messageId')
  let dedupKey: string
  if (isMissing(conversationId) || isMissing(messageId)) {
    delete provenance['dedupKey.conversationId']
    delete provenance['dedupKey.messageId']
    dedupKey = createHash('sha256').update(JSON.stringify(payload)).digest('hex')
  } else {
    dedupKey = createHash('sha256').update(`chatgpt:${String(conversationId)}:${String(messageId)}`).digest('hex')
  }

  // --- ts -----------------------------------------------------------------
  const rawTs = read('ts')
  let ts: string
  if (typeof rawTs === 'number') {
    ts = new Date(rawTs * 1000).toISOString()
  } else {
    delete provenance.ts
    ts = EPOCH_ISO
  }

  // --- model ----------------------------------------------------------------
  const rawModel = read('model')
  const model = isMissing(rawModel) ? 'unknown' : String(rawModel)

  // --- promptChars / responseChars ------------------------------------------
  const rawPromptParts = read('promptChars')
  const promptChars = sumStringLengths(rawPromptParts)

  const rawResponseParts = read('responseChars')
  const responseChars = sumStringLengths(rawResponseParts)

  // --- usage ------------------------------------------------------------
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

export const chatgptWebV1: ProviderParser = {
  provider: 'chatgpt',
  surface: 'web',
  generation: 'v1',
  paths: CHATGPT_WEB_V1_PATHS,
  fingerprintPaths: [...SHARED_FINGERPRINT, '$.response.message.metadata.usage'],
  parse(payload: unknown): CanonicalEvent {
    return parseChatgptWeb(CHATGPT_WEB_V1_PATHS, 'v1', payload)
  },
}

export const chatgptWebV2: ProviderParser = {
  provider: 'chatgpt',
  surface: 'web',
  generation: 'v2',
  paths: CHATGPT_WEB_V2_PATHS,
  fingerprintPaths: [...SHARED_FINGERPRINT, '$.response.message.metadata.client_telemetry'],
  parse(payload: unknown): CanonicalEvent {
    return parseChatgptWeb(CHATGPT_WEB_V2_PATHS, 'v2', payload)
  },
}

export const chatgptParsers: ProviderParser[] = [chatgptWebV1, chatgptWebV2]

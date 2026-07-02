import type { CanonicalEvent, FieldPaths, ProviderParser } from '../schema'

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
export const chatgptWebV1: ProviderParser = {
  provider: 'chatgpt',
  surface: 'web',
  generation: 'v1',
  paths: CHATGPT_WEB_V1_PATHS,
  fingerprintPaths: [...SHARED_FINGERPRINT, '$.response.message.metadata.usage'],
  parse(payload: unknown): CanonicalEvent {
    throw new Error('not implemented: chatgptWebV1.parse')
  },
}

export const chatgptWebV2: ProviderParser = {
  provider: 'chatgpt',
  surface: 'web',
  generation: 'v2',
  paths: CHATGPT_WEB_V2_PATHS,
  fingerprintPaths: [...SHARED_FINGERPRINT, '$.response.message.metadata.client_telemetry'],
  parse(payload: unknown): CanonicalEvent {
    throw new Error('not implemented: chatgptWebV2.parse')
  },
}

export const chatgptParsers: ProviderParser[] = [chatgptWebV1, chatgptWebV2]

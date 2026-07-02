import type { Provider } from './schema'

// `mutate` fabricates the vendor's next UI refresh: a drifted payload derived
// from a real capture. Deterministic — same input, same output. Each mutation
// is a plausible, real-world "field moved / key renamed" that a naive parser
// swallows in silence and `check` catches by the vanished provenance path.
//
// chatgpt (MUST mirror CHATGPT_WEB_V2_PATHS in parsers/chatgpt.ts):
//   MOVE:   response.message.metadata.usage
//        -> response.message.metadata.client_telemetry.aggregate.tokens.usage
//   RENAME: input_tokens -> prompt_tokens, output_tokens -> completion_tokens
//
// claude: RENAME response.chat_messages -> response.messages (an API refresh).
//   The conversation parser reads response text from chat_messages[1]..., so it
//   silently reports 0 response chars; check flags that provenance path.
//
// gemini: INSERT a field into the candidate array at response[4][0], shifting
//   the content that held the reply from index [1] to [2] (the classic
//   positional reindex a schemaless array is prone to). responseChars read
//   $.response[4][0][1][0]; that slot now holds the inserted value, so the read
//   goes missing, responseChars silently reads 0, and check flags the path.
//
// Input is never mutated in place (structuredClone first).

export const mutations: Partial<Record<Provider, (payload: unknown) => unknown>> = {
  chatgpt: mutateChatgptV1ToV2,
  claude: mutateClaudeV1ToV2,
  gemini: mutateGeminiV1ToV2,
}

interface ChatgptV1Usage {
  input_tokens: number
  output_tokens: number
}

function isChatgptV1Usage(value: unknown): value is ChatgptV1Usage {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>).input_tokens === 'number' &&
    typeof (value as Record<string, unknown>).output_tokens === 'number'
  )
}

export function mutateChatgptV1ToV2(payload: unknown): unknown {
  const cloned = structuredClone(payload)

  const response =
    typeof cloned === 'object' && cloned !== null
      ? (cloned as Record<string, unknown>).response
      : undefined
  const message =
    typeof response === 'object' && response !== null
      ? (response as Record<string, unknown>).message
      : undefined
  const metadata =
    typeof message === 'object' && message !== null
      ? (message as Record<string, unknown>).metadata
      : undefined

  const usage =
    typeof metadata === 'object' && metadata !== null
      ? (metadata as Record<string, unknown>).usage
      : undefined

  if (!isChatgptV1Usage(usage)) {
    throw new Error(
      'input is not a chatgpt v1 payload (no usage at $.response.message.metadata.usage)',
    )
  }

  const metadataRecord = metadata as Record<string, unknown>
  delete metadataRecord.usage
  metadataRecord.client_telemetry = {
    aggregate: {
      tokens: {
        usage: {
          prompt_tokens: usage.input_tokens,
          completion_tokens: usage.output_tokens,
        },
      },
    },
  }

  return cloned
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

export function mutateClaudeV1ToV2(payload: unknown): unknown {
  const cloned = structuredClone(payload)
  const response = asObject(asObject(cloned)?.response)
  if (!response || !Array.isArray(response.chat_messages)) {
    throw new Error(
      'input is not a claude conversation payload (no array at $.response.chat_messages)',
    )
  }
  response.messages = response.chat_messages
  delete response.chat_messages
  return cloned
}

export function mutateGeminiV1ToV2(payload: unknown): unknown {
  const cloned = structuredClone(payload)
  const response = asObject(cloned)?.response
  // response is a positional array; the reply text lives at [4][0][1].
  const candidate = Array.isArray(response) ? response[4]?.[0] : undefined
  if (!Array.isArray(candidate) || !Array.isArray(candidate[1])) {
    throw new Error(
      'input is not a gemini payload (no array at $.response[4][0][1])',
    )
  }
  // Google inserts a new scalar field at index 1, shifting the content array
  // that held the reply to [2]. $.response[4][0][1][0] now reads into a string,
  // i.e. undefined — the silent miss.
  candidate.splice(1, 0, 'gemini-2.5-flash')
  return cloned
}

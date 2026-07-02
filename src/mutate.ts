import type { Provider } from './schema'

// `mutate` fabricates the vendor's next UI refresh: a v2 fixture derived from
// a committed v1 fixture. Deterministic — same input, same output — so
// mutated fixtures are reproducible and committable.
//
// chatgpt spec (MUST mirror CHATGPT_WEB_V2_PATHS in parsers/chatgpt.ts):
//   MOVE:   response.message.metadata.usage
//        -> response.message.metadata.client_telemetry.aggregate.tokens.usage
//   RENAME: input_tokens -> prompt_tokens, output_tokens -> completion_tokens
// Everything else is untouched. Input payload is not mutated in place
// (deep-clone first, e.g. structuredClone).

export const mutations: Partial<Record<Provider, (payload: unknown) => unknown>> = {
  chatgpt: mutateChatgptV1ToV2,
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

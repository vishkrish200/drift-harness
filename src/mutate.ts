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

export function mutateChatgptV1ToV2(payload: unknown): unknown {
  throw new Error('not implemented: mutateChatgptV1ToV2')
}

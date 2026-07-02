import { describe, expect, it } from 'vitest'
import { classify } from '../src/dispatch'
import { mutateChatgptV1ToV2 } from '../src/mutate'
import {
  CHATGPT_API_V2_PATHS,
  chatgptParsers,
  chatgptApiV1,
  chatgptApiV2,
} from '../src/parsers/chatgpt'
import { getAtPath } from '../src/jsonpath'
import type { ProviderParser } from '../src/schema'

// Minimal synthetic v1-shaped payload: just enough structure to satisfy the
// fingerprintPaths (content.parts, metadata.model_slug, metadata.usage) and
// the usage-move mutation (metadata.usage.{input_tokens,output_tokens}),
// plus conversation_id since it's part of the documented fixture envelope.
function makeV1Payload() {
  return {
    response: {
      conversation_id: 'conv-123',
      message: {
        id: 'msg-456',
        content: {
          content_type: 'text',
          parts: ['hello world'],
        },
        metadata: {
          model_slug: 'gpt-4',
          usage: {
            input_tokens: 42,
            output_tokens: 7,
          },
        },
      },
    },
  }
}

describe('classify', () => {
  it('picks generation v1 for a v1-shaped payload and returns matchedPaths', () => {
    const payload = makeV1Payload()
    const result = classify(payload, chatgptParsers)

    expect(result.parser).not.toBeNull()
    if (result.parser === null) return // narrow for TS
    expect(result.parser.generation).toBe('v1')
    expect(result.parser.provider).toBe('chatgpt')
    expect(result.matchedPaths).toEqual(chatgptApiV1.fingerprintPaths)
  })

  it('picks generation v2 for a mutated payload', () => {
    const mutated = mutateChatgptV1ToV2(makeV1Payload())
    const result = classify(mutated, chatgptParsers)

    expect(result.parser).not.toBeNull()
    if (result.parser === null) return // narrow for TS
    expect(result.parser.generation).toBe('v2')
    expect(result.parser.provider).toBe('chatgpt')
    expect(result.matchedPaths).toEqual(chatgptApiV2.fingerprintPaths)
  })

  it('returns parser: null with a reason string on an empty object', () => {
    const result = classify({}, chatgptParsers)

    expect(result.parser).toBeNull()
    if (result.parser !== null) return // narrow for TS
    expect(typeof result.reason).toBe('string')
    expect(result.reason.length).toBeGreaterThan(0)
  })

  it('returns a reason naming "no candidates" when candidates is empty', () => {
    const result = classify(makeV1Payload(), [])

    expect(result.parser).toBeNull()
    if (result.parser !== null) return // narrow for TS
    expect(result.reason.toLowerCase()).toContain('no candidates')
  })

  it('ties break to the lexicographically later generation', () => {
    const sharedFingerprint = ['$.response.message.content.parts']
    const fakeV1: ProviderParser = {
      provider: 'chatgpt',
      surface: 'web',
      generation: 'v1',
      paths: {},
      fingerprintPaths: sharedFingerprint,
      parse: () => {
        throw new Error('not used in this test')
      },
    }
    const fakeV2: ProviderParser = {
      provider: 'chatgpt',
      surface: 'web',
      generation: 'v2',
      paths: {},
      fingerprintPaths: sharedFingerprint,
      parse: () => {
        throw new Error('not used in this test')
      },
    }

    const payload = makeV1Payload()
    const result = classify(payload, [fakeV1, fakeV2])

    expect(result.parser).not.toBeNull()
    if (result.parser === null) return // narrow for TS
    expect(result.parser.generation).toBe('v2')
  })
})

describe('mutateChatgptV1ToV2', () => {
  it('resolves both usage paths in CHATGPT_WEB_V2_PATHS to the expected numbers', () => {
    const mutated = mutateChatgptV1ToV2(makeV1Payload())

    const inputTokens = getAtPath(mutated, CHATGPT_API_V2_PATHS['usage.inputTokens'] as string)
    const outputTokens = getAtPath(mutated, CHATGPT_API_V2_PATHS['usage.outputTokens'] as string)

    expect(inputTokens).toBe(42)
    expect(outputTokens).toBe(7)
  })

  it('resolves the v1 usage path to undefined on the mutated payload', () => {
    const mutated = mutateChatgptV1ToV2(makeV1Payload())

    const v1InputTokens = getAtPath(mutated, '$.response.message.metadata.usage.input_tokens')
    expect(v1InputTokens).toBeUndefined()
  })

  it('does not mutate the original payload', () => {
    const original = makeV1Payload()
    const preClone = structuredClone(original)

    mutateChatgptV1ToV2(original)

    expect(original).toEqual(preClone)
  })

  it('throws its exact error on a payload without usage', () => {
    const payload = makeV1Payload()
    delete (payload.response.message.metadata as { usage?: unknown }).usage

    expect(() => mutateChatgptV1ToV2(payload)).toThrowError(
      'input is not a chatgpt v1 payload (no usage at $.response.message.metadata.usage)',
    )
  })
})

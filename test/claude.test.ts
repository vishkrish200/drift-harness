import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import {
  claudeWebConversation,
  claudeWebStream,
  claudeParsers,
  CLAUDE_WEB_CONVERSATION_PATHS,
  CLAUDE_WEB_STREAM_PATHS,
} from '../src/parsers/claude'
import { classify } from '../src/dispatch'
import { loadSseFixture, assembleClaudeStream, parseSseStream, reassemble } from '../src/sse'

const FIXTURE_JSON = new URL('../fixtures/claude/web-chat-v1.json', import.meta.url)
const FIXTURE_SSE = new URL('../fixtures/claude/web-chat-v1.sse.txt', import.meta.url)

function loadConversationPayload(): unknown {
  return JSON.parse(readFileSync(FIXTURE_JSON, 'utf-8'))
}

function loadStreamPayload(): unknown {
  return loadSseFixture(readFileSync(FIXTURE_SSE, 'utf-8'))
}

describe('classify', () => {
  it('routes the conversation JSON fixture to v1-conversation', () => {
    const payload = loadConversationPayload()
    const result = classify(payload, claudeParsers)
    expect(result.parser?.generation).toBe('v1-conversation')
  })

  it('routes the reassembled SSE fixture to v1-stream', () => {
    const payload = loadStreamPayload()
    const result = classify(payload, claudeParsers)
    expect(result.parser?.generation).toBe('v1-stream')
  })
})

describe('claudeWebConversation.parse', () => {
  it('parses the conversation fixture with null usage, no usage provenance, and full field coverage', () => {
    const payload = loadConversationPayload()
    const event = claudeWebConversation.parse(payload)

    expect(event.usage).toBeNull()
    expect(Object.keys(event.provenance).some((k) => k.startsWith('usage.'))).toBe(false)

    expect(event.promptChars).toBe('Name one primary color. One word.'.length)
    expect(event.promptChars).toBe(33)
    expect(event.responseChars).toBe(3)
    expect(event.model).toBe('claude-fable-5')
    expect(event.provider).toBe('claude')
    expect(event.surface).toBe('web')
    expect(event.formatGeneration).toBe('v1-conversation')

    const expectedKeys = Object.keys(CLAUDE_WEB_CONVERSATION_PATHS).sort()
    expect(Object.keys(event.provenance).sort()).toEqual(expectedKeys)
  })
})

describe('claudeWebStream.parse', () => {
  it('parses the reassembled stream fixture with degraded promptChars and full field coverage', () => {
    const payload = loadStreamPayload()
    const event = claudeWebStream.parse(payload)

    expect(event.responseChars).toBe(3)
    expect(event.promptChars).toBe(0)
    expect(event.provenance).not.toHaveProperty('promptChars')
    expect(event.usage).toBeNull()
    expect(event.formatGeneration).toBe('v1-stream')

    const expectedKeys = Object.keys(CLAUDE_WEB_STREAM_PATHS).sort()
    expect(Object.keys(event.provenance).sort()).toEqual(expectedKeys)

    const raw = payload as { response: { message: { content: [{ start_timestamp: string }] } } }
    expect(event.ts).toBe(raw.response.message.content[0].start_timestamp)
  })
})

describe('cross-format dedup', () => {
  it('the same exchange captured through both formats dedupes to the same key', () => {
    const conversationEvent = claudeWebConversation.parse(loadConversationPayload())
    const streamEvent = claudeWebStream.parse(loadStreamPayload())

    expect(conversationEvent.dedupKey).toBe(streamEvent.dedupKey)
  })
})

describe('determinism', () => {
  it('parsing the same conversation payload twice yields deeply equal events', () => {
    const payload = loadConversationPayload()
    const first = claudeWebConversation.parse(payload)
    const second = claudeWebConversation.parse(payload)
    expect(first).toEqual(second)
  })

  it('parsing the same stream payload twice yields deeply equal events', () => {
    const payload = loadStreamPayload()
    const first = claudeWebStream.parse(payload)
    const second = claudeWebStream.parse(payload)
    expect(first).toEqual(second)
  })
})

describe('assembleClaudeStream', () => {
  it('concatenates multiple text_delta frames in stream order', () => {
    const frames = [
      { type: 'message_start', message: { id: 'msg_1', uuid: 'abc-uuid', model: 'claude-fable-5', content: [] } },
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '', citations: [], start_timestamp: 'T0', stop_timestamp: null },
      },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Hel' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo, ' } },
      { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'world' } },
      { type: 'content_block_stop', index: 0, stop_timestamp: 'T1' },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' } },
      { type: 'message_stop' },
    ]

    const assembled = assembleClaudeStream(frames) as {
      message: { uuid: string; stop_reason: string; content: [{ text: string; stop_timestamp: string }] }
    }

    expect(assembled.message.content[0].text).toBe('Hello, world')
    expect(assembled.message.content[0].stop_timestamp).toBe('T1')
    expect(assembled.message.stop_reason).toBe('end_turn')
    expect(assembled.message.uuid).toBe('abc-uuid')
  })

  it('loadSseFixture routes the claude fixture through assembleClaudeStream', () => {
    const text = readFileSync(FIXTURE_SSE, 'utf-8')
    const payload = loadSseFixture(text) as { response: { message: { content: [{ text: string }] } } }
    expect(payload.response.message.content[0].text).toBe('Red')
  })

  it('a chatgpt-style frame list (no message_start) still deep-merges via reassemble', () => {
    const frames = [{ a: 1, nested: { x: 1 } }, { a: 2, nested: { y: 2 } }]
    const text = frames.map((f) => `data: ${JSON.stringify(f)}`).join('\n\n') + '\n\ndata: [DONE]\n'
    const payload = loadSseFixture(text) as { response: { a: number; nested: { x: number; y: number } } }

    expect(payload.response).toEqual({ a: 2, nested: { x: 1, y: 2 } })
    // Sanity: matches calling reassemble directly on the parsed frames.
    expect(payload.response).toEqual(reassemble(parseSseStream(text)))
  })
})

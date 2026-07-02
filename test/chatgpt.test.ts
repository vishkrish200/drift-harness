import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { chatgptWebV1, CHATGPT_WEB_V1_PATHS } from '../src/parsers/chatgpt'
import { parseSseStream, loadSseFixture } from '../src/sse'

const FIXTURE_JSON = new URL('../fixtures/chatgpt/web-chat-v1.json', import.meta.url)
const FIXTURE_SSE = new URL('../fixtures/chatgpt/web-chat-v1.sse.txt', import.meta.url)

describe('chatgptWebV1.parse', () => {
  it('parses the v1.json fixture with non-null usage and full provenance', () => {
    const payload = JSON.parse(readFileSync(FIXTURE_JSON, 'utf-8'))
    const event = chatgptWebV1.parse(payload)

    expect(event.usage).not.toBeNull()
    expect(event.provider).toBe('chatgpt')
    expect(event.surface).toBe('web')
    expect(event.formatGeneration).toBe('v1')

    const expectedKeys = Object.keys(CHATGPT_WEB_V1_PATHS).sort()
    expect(expectedKeys).toHaveLength(8)
    expect(Object.keys(event.provenance).sort()).toEqual(expectedKeys)
  })

  it('parses the reassembled .sse.txt fixture with non-null usage and degraded promptChars', () => {
    const text = readFileSync(FIXTURE_SSE, 'utf-8')
    const payload = loadSseFixture(text)
    const event = chatgptWebV1.parse(payload)

    expect(event.usage).not.toBeNull()
    expect(event.promptChars).toBe(0)
    expect(event.provenance).not.toHaveProperty('promptChars')
  })

  it('produces different dedupKeys for the two fixtures', () => {
    const jsonPayload = JSON.parse(readFileSync(FIXTURE_JSON, 'utf-8'))
    const ssePayload = loadSseFixture(readFileSync(FIXTURE_SSE, 'utf-8'))

    const jsonEvent = chatgptWebV1.parse(jsonPayload)
    const sseEvent = chatgptWebV1.parse(ssePayload)

    expect(jsonEvent.dedupKey).not.toBe(sseEvent.dedupKey)
  })

  it('is deterministic: parsing the same payload twice yields deeply equal events', () => {
    const payload = JSON.parse(readFileSync(FIXTURE_JSON, 'utf-8'))
    const first = chatgptWebV1.parse(payload)
    const second = chatgptWebV1.parse(payload)

    expect(first).toEqual(second)
  })
})

describe('parseSseStream', () => {
  it('skips [DONE], event:, and comment lines, keeping only JSON data frames', () => {
    const text = readFileSync(FIXTURE_SSE, 'utf-8')
    const frames = parseSseStream(text)

    // The fixture has 8 growing `data: {...}` frames plus a trailing
    // `data: [DONE]` sentinel, interleaved with `event:` and `:` comment lines.
    expect(frames).toHaveLength(8)
    for (const frame of frames) {
      expect(frame).not.toBe('[DONE]')
      expect(typeof frame).toBe('object')
    }
  })
})

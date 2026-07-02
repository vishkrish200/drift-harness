import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import { classify } from '../src/dispatch'
import {
  chatgptApiV1,
  chatgptWebV1,
  chatgptParsers,
  CHATGPT_API_V1_PATHS,
  CHATGPT_WEB_PATHS,
} from '../src/parsers/chatgpt'
import { parseSseStream, loadSseFixture } from '../src/sse'

const API_JSON = new URL('../fixtures/chatgpt/api-chat-v1.json', import.meta.url)
const API_SSE = new URL('../fixtures/chatgpt/api-chat-v1.sse.txt', import.meta.url)
const WEB_JSON = new URL('../fixtures/chatgpt/web-chat-v1.json', import.meta.url)

describe('chatgpt api/v1 (usage-bearing surface)', () => {
  it('parses the api fixture with non-null usage and full provenance', () => {
    const payload = JSON.parse(readFileSync(API_JSON, 'utf-8'))
    const event = chatgptApiV1.parse(payload)

    expect(event.usage).not.toBeNull()
    expect(event.provider).toBe('chatgpt')
    expect(event.surface).toBe('api')
    expect(event.formatGeneration).toBe('v1')

    const expectedKeys = Object.keys(CHATGPT_API_V1_PATHS).sort()
    expect(expectedKeys).toHaveLength(8)
    expect(Object.keys(event.provenance).sort()).toEqual(expectedKeys)
  })

  it('parses the reassembled .sse.txt fixture with non-null usage and degraded promptChars', () => {
    const event = chatgptApiV1.parse(loadSseFixture(readFileSync(API_SSE, 'utf-8')))
    expect(event.usage).not.toBeNull()
    expect(event.promptChars).toBe(0)
    expect(event.provenance).not.toHaveProperty('promptChars')
  })

  it('classifies a usage-bearing payload as api/v1, not web', () => {
    const payload = JSON.parse(readFileSync(API_JSON, 'utf-8'))
    const c = classify(payload, chatgptParsers)
    expect(c.parser?.surface).toBe('api')
    expect(c.parser?.generation).toBe('v1')
  })

  it('is deterministic', () => {
    const payload = JSON.parse(readFileSync(API_JSON, 'utf-8'))
    expect(chatgptApiV1.parse(payload)).toEqual(chatgptApiV1.parse(payload))
  })
})

describe('chatgpt web/v1 (real capture: usage no longer exposed)', () => {
  it('parses the real web fixture with usage as a truthful null', () => {
    const payload = JSON.parse(readFileSync(WEB_JSON, 'utf-8'))
    const event = chatgptWebV1.parse(payload)

    expect(event.usage).toBeNull()
    expect(event.surface).toBe('web')
    expect(event.formatGeneration).toBe('web-v1')
    // no usage path is declared, so none appears in provenance
    expect(Object.keys(event.provenance).some((k) => k.startsWith('usage.'))).toBe(false)
    expect('usage.inputTokens' in CHATGPT_WEB_PATHS).toBe(false)
    // but the fields the web surface DOES carry are all present
    expect(event.responseChars).toBeGreaterThan(0)
    expect(event.model).not.toBe('unknown')
  })

  it('routes a usage-less payload to web/v1 (dispatch by marker count)', () => {
    const payload = JSON.parse(readFileSync(WEB_JSON, 'utf-8'))
    const c = classify(payload, chatgptParsers)
    expect(c.parser?.surface).toBe('web')
    expect(c.parser?.generation).toBe('web-v1')
  })
})

describe('parseSseStream', () => {
  it('skips [DONE], event:, and comment lines, keeping only JSON data frames', () => {
    const frames = parseSseStream(readFileSync(API_SSE, 'utf-8'))
    expect(frames).toHaveLength(8)
    for (const frame of frames) {
      expect(frame).not.toBe('[DONE]')
      expect(typeof frame).toBe('object')
    }
  })
})

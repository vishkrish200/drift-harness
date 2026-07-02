import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { isDeltaV1Stream, reassembleDeltaV1 } from '../src/delta-sse'
import { loadSseFixture } from '../src/sse'
import { classify } from '../src/dispatch'
import { chatgptParsers, chatgptWebV1 } from '../src/parsers/chatgpt'

describe('delta_encoding v1 reassembly', () => {
  it('detects the v1 version marker', () => {
    expect(isDeltaV1Stream(['v1', {}])).toBe(true)
    expect(isDeltaV1Stream([{ type: 'message_start' }])).toBe(false)
  })

  it('applies root add, then a patch batch of pointer ops', () => {
    const frames = [
      'v1',
      { type: 'control_event_ignored' },
      { p: '', o: 'add', v: { message: { content: { parts: [''] }, status: 'in_progress' } }, c: 0 },
      {
        o: 'patch',
        v: [
          { p: '/message/content/parts/0', o: 'append', v: 'Red' },
          { p: '/message/status', o: 'replace', v: 'finished_successfully' },
        ],
      },
    ]
    const doc = reassembleDeltaV1(frames) as any
    expect(doc.message.content.parts[0]).toBe('Red')
    expect(doc.message.status).toBe('finished_successfully')
  })

  it('treats a bare {v} frame as a continuation of the last op (token streaming)', () => {
    // root add, then an explicit append, then bare {v} continuations that must
    // append to the SAME path — this is how a multi-token reply streams.
    const frames = [
      'v1',
      { p: '', o: 'add', v: { message: { content: { parts: [''] } } }, c: 0 },
      { p: '/message/content/parts/0', o: 'append', v: 'Hel', c: 1 },
      { v: 'lo ', c: 2 },
      { v: 'world', c: 3 },
    ]
    const doc = reassembleDeltaV1(frames) as any
    expect(doc.message.content.parts[0]).toBe('Hello world')
  })

  it('treats bare {v} after a root add as a root replace (snapshot stream)', () => {
    const frames = [
      'v1',
      { p: '', o: 'add', v: { message: { id: 'a' } }, c: 0 },
      { v: { message: { id: 'b' } }, c: 1 },
    ]
    const doc = reassembleDeltaV1(frames) as any
    expect(doc.message.id).toBe('b')
  })
})

describe('real chatgpt web stream fixture', () => {
  const record = () => loadSseFixture(readFileSync('fixtures/chatgpt/web-chat-v1.sse.txt', 'utf8'))

  it('reassembles to the assistant reply and classifies as web/v1', () => {
    const rec = record() as any
    expect(rec.response.message.content.parts).toEqual(['Red'])
    expect(rec.response.message.author.role).toBe('assistant')
    expect(classify(rec, chatgptParsers).parser?.generation).toBe('web-v1')
  })

  it('parses truthfully: no usage, and model absent from the stream', () => {
    const event = chatgptWebV1.parse(record())
    expect(event.usage).toBeNull()
    expect(event.responseChars).toBe(3)
    expect(event.model).toBe('unknown') // model_slug travels on the conversation endpoint, not the stream
  })
})

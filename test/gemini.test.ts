import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { classify } from '../src/dispatch'
import { geminiParsers, geminiWeb, GEMINI_WEB_PATHS } from '../src/parsers/gemini'
import { parseBatchexecute, extractWrbFr, loadBatchexecuteFixture } from '../src/batchexecute'

const FIXTURE = 'fixtures/gemini/web-chat-v1.batchexecute.txt'
const load = () => loadBatchexecuteFixture(readFileSync(FIXTURE, 'utf8'))

describe('batchexecute decoding', () => {
  it('strips the )]}\' prefix and parses every chunk', () => {
    const chunks = parseBatchexecute(readFileSync(FIXTURE, 'utf8'))
    expect(chunks.length).toBeGreaterThan(1)
    expect(extractWrbFr(chunks).length).toBeGreaterThan(1)
  })

  it('reassembles to the most complete snapshot', () => {
    const rec = load() as { response: unknown[] }
    // final snapshot carries the full reply text at [4][0][1][0]
    const text = (rec.response as any)[4][0][1][0]
    expect(typeof text).toBe('string')
    expect(text).toContain('print(4 + 5)')
  })

  it('carries no PII from the original capture', () => {
    const raw = readFileSync(FIXTURE, 'utf8')
    expect(raw).not.toMatch(/MSHC Layout|Anandnagar|7f29ed2da3727576/)
  })
})

describe('gemini parser', () => {
  it('classifies the fixture as gemini/v1', () => {
    const c = classify(load(), geminiParsers)
    expect(c.parser?.provider).toBe('gemini')
    expect(c.parser?.generation).toBe('v1')
  })

  it('records usage as a truthful null with no usage provenance', () => {
    const ev = geminiWeb.parse(load())
    expect(ev.usage).toBeNull()
    expect(Object.keys(ev.provenance).some((k) => k.startsWith('usage.'))).toBe(false)
  })

  it('extracts responseChars and covers every declared path in provenance', () => {
    const ev = geminiWeb.parse(load())
    expect(ev.responseChars).toBeGreaterThan(0)
    for (const key of Object.keys(GEMINI_WEB_PATHS)) {
      expect(ev.provenance[key]).toBe(GEMINI_WEB_PATHS[key])
    }
  })

  it('defaults model/ts/promptChars — none travel in the stream', () => {
    const ev = geminiWeb.parse(load())
    expect(ev.model).toBe('unknown')
    expect(ev.promptChars).toBe(0)
    expect(ev.ts).toBe('1970-01-01T00:00:00.000Z')
    expect(ev.provenance.model).toBeUndefined()
    expect(ev.provenance.ts).toBeUndefined()
  })

  it('is deterministic', () => {
    expect(geminiWeb.parse(load())).toEqual(geminiWeb.parse(load()))
  })
})

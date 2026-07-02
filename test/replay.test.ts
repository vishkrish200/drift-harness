import { describe, it, expect, beforeAll } from 'vitest'
import {
  loadFixtures,
  replayAll,
  renderCoverageReport,
  type FixtureRef,
  type ReplayRow,
} from '../src/replay'
import { CanonicalEventSchema, type ProviderParser, type CanonicalEvent } from '../src/schema'
import { registry } from '../src/parsers'

// ============================================================================
// Part 1: Synthetic tests (always runs)
// ============================================================================

describe('replay harness - synthetic tests', () => {
  let parsers: ProviderParser[]

  beforeAll(() => {
    // Create two fake ProviderParser objects for 'chatgpt' provider
    const chatgptV1: ProviderParser = {
      provider: 'chatgpt',
      surface: 'web',
      generation: 'v1',
      paths: {
        model: '$.model',
        'usage.inputTokens': '$.u.in',
      },
      fingerprintPaths: ['$.marker.v1'],
      parse(payload: unknown): CanonicalEvent {
        return CanonicalEventSchema.parse({
          dedupKey: 'fake-v1-key',
          provider: 'chatgpt',
          surface: 'web',
          formatGeneration: 'v1',
          ts: '2026-01-01T00:00:00.000Z',
          model: 'gpt-4',
          promptChars: 10,
          responseChars: 20,
          usage: { inputTokens: 100, outputTokens: 50 },
          provenance: {
            model: '$.model',
            'usage.inputTokens': '$.u.in',
            'usage.outputTokens': '$.u.out', // extra field for this test
          },
        })
      },
    }

    const chatgptV2: ProviderParser = {
      provider: 'chatgpt',
      surface: 'web',
      generation: 'v2',
      paths: {
        model: '$.model',
        'usage.inputTokens': '$.u.in',
      },
      fingerprintPaths: ['$.marker.v2'],
      parse(payload: unknown): CanonicalEvent {
        return CanonicalEventSchema.parse({
          dedupKey: 'fake-v2-key',
          provider: 'chatgpt',
          surface: 'web',
          formatGeneration: 'v2',
          ts: '2026-01-01T00:00:00.000Z',
          model: 'gpt-4',
          promptChars: 10,
          responseChars: 20,
          usage: { inputTokens: 100, outputTokens: 50 },
          provenance: {
            model: '$.model',
            'usage.inputTokens': '$.u.in',
            'usage.outputTokens': '$.u.out',
          },
        })
      },
    }

    const failingParser: ProviderParser = {
      provider: 'chatgpt',
      surface: 'web',
      generation: 'failing',
      paths: {
        model: '$.model',
      },
      fingerprintPaths: ['$.marker.fail'],
      parse(): CanonicalEvent {
        throw new Error('Parser intentionally broken')
      },
    }

    parsers = [chatgptV1, chatgptV2, failingParser]
  })

  it('should create complete rows for fully resolved parsers', () => {
    const fixtures: FixtureRef[] = [
      {
        provider: 'chatgpt',
        file: 'chatgpt/complete-fixture.json',
        payload: { marker: { v1: true }, model: 'gpt-4', u: { in: 100, out: 50 } },
      },
    ]

    const rows = replayAll(parsers, fixtures)
    expect(rows).toHaveLength(1)

    const row = rows[0]!
    expect(row.status).toBe('complete')
    expect(row.generation).toBe('v1')
    expect(row.missingFields).toHaveLength(0)
    expect(row.event).not.toBeNull()
    expect(row.event?.provenance).toHaveProperty('model')
    expect(row.event?.provenance).toHaveProperty('usage.inputTokens')
  })

  it('should create partial rows when some provenance fields are missing', () => {
    // Create a parser that expects more fields than the payload provides
    const partialParser: ProviderParser = {
      provider: 'claude',
      surface: 'api',
      generation: 'v1',
      paths: {
        model: '$.model',
        'usage.inputTokens': '$.usage.in',
        'usage.outputTokens': '$.usage.out',
      },
      fingerprintPaths: ['$.type'],
      parse(payload: unknown): CanonicalEvent {
        // Simulate a parser that only finds model in provenance
        return CanonicalEventSchema.parse({
          dedupKey: 'partial-key',
          provider: 'claude',
          surface: 'api',
          formatGeneration: 'v1',
          ts: '2026-01-01T00:00:00.000Z',
          model: 'claude-3',
          promptChars: 10,
          responseChars: 20,
          usage: null, // usage couldn't be fully resolved
          provenance: {
            model: '$.model', // only this field was found
          },
        })
      },
    }

    const fixtures: FixtureRef[] = [
      {
        provider: 'claude',
        file: 'claude/partial-fixture.json',
        payload: { type: 'message', model: 'claude-3' },
      },
    ]

    const rows = replayAll([partialParser], fixtures)
    expect(rows).toHaveLength(1)

    const row = rows[0]!
    expect(row.status).toBe('partial')
    expect(row.missingFields).toContain('usage.inputTokens')
    expect(row.missingFields).toContain('usage.outputTokens')
    expect(row.event).not.toBeNull()
  })

  it('should create failed rows when payload does not match any fingerprint', () => {
    // No fixture matches either v1 or v2 marker
    const fixtures: FixtureRef[] = [
      {
        provider: 'chatgpt',
        file: 'chatgpt/unclassifiable.json',
        payload: { model: 'gpt-4' }, // No marker.v1 or marker.v2
      },
    ]

    const rows = replayAll(parsers, fixtures)
    expect(rows).toHaveLength(1)

    const row = rows[0]!
    expect(row.status).toBe('failed')
    expect(row.generation).toBeNull()
    expect(row.event).toBeNull()
    expect(row.error).toBeDefined()
  })

  it('should create failed rows when parse throws', () => {
    const fixtures: FixtureRef[] = [
      {
        provider: 'chatgpt',
        file: 'chatgpt/throws.json',
        payload: { marker: { fail: true }, model: 'gpt-4' },
      },
    ]

    const rows = replayAll(parsers, fixtures)
    expect(rows).toHaveLength(1)

    const row = rows[0]!
    expect(row.status).toBe('failed')
    expect(row.generation).toBe('failing')
    expect(row.event).toBeNull()
    expect(row.error).toContain('intentionally broken')
  })

  it('should render coverage report with proper formatting', () => {
    const rows: ReplayRow[] = [
      {
        provider: 'chatgpt',
        file: 'chatgpt/fixture1.json',
        generation: 'v1',
        status: 'complete',
        missingFields: [],
        event: CanonicalEventSchema.parse({
          dedupKey: 'key1',
          provider: 'chatgpt',
          surface: 'web',
          formatGeneration: 'v1',
          ts: '2026-01-01T00:00:00.000Z',
          model: 'gpt-4',
          promptChars: 10,
          responseChars: 20,
          usage: { inputTokens: 100, outputTokens: 50 },
          provenance: { model: '$.model' },
        }),
      },
      {
        provider: 'chatgpt',
        file: 'chatgpt/fixture2.json',
        generation: 'v1',
        status: 'partial',
        missingFields: ['usage.inputTokens', 'usage.outputTokens'],
        event: CanonicalEventSchema.parse({
          dedupKey: 'key2',
          provider: 'chatgpt',
          surface: 'web',
          formatGeneration: 'v1',
          ts: '2026-01-01T00:00:00.000Z',
          model: 'gpt-4',
          promptChars: 10,
          responseChars: 20,
          usage: null,
          provenance: { model: '$.model' },
        }),
      },
      {
        provider: 'chatgpt',
        file: 'chatgpt/fixture3.json',
        generation: null,
        status: 'failed',
        missingFields: [],
        event: null,
        error: 'No matching parser found',
      },
      {
        provider: 'claude',
        file: 'claude/fixture1.json',
        generation: 'v1',
        status: 'complete',
        missingFields: [],
        event: CanonicalEventSchema.parse({
          dedupKey: 'key3',
          provider: 'claude',
          surface: 'api',
          formatGeneration: 'v1',
          ts: '2026-01-01T00:00:00.000Z',
          model: 'claude-3',
          promptChars: 10,
          responseChars: 20,
          usage: { inputTokens: 100, outputTokens: 50 },
          provenance: { model: '$.model' },
        }),
      },
    ]

    const report = renderCoverageReport(rows)
    const lines = report.split('\n')

    // Check that chatgpt line is present with correct counts
    expect(lines[0]).toContain('chatgpt')
    expect(lines[0]).toContain('3 fixtures')
    expect(lines[0]).toContain('1 complete')
    expect(lines[0]).toContain('1 partial')
    expect(lines[0]).toContain('1 failed')

    // Check that detail lines for partial and failed are present
    expect(report).toContain('chatgpt/fixture2.json')
    expect(report).toContain('partial')
    expect(report).toContain('missing: usage.inputTokens, usage.outputTokens')
    expect(report).toContain('chatgpt/fixture3.json')
    expect(report).toContain('failed')

    // Check that claude line is present
    expect(report).toContain('claude  1 fixture: 1 complete')
  })

  it('should omit zero-count categories in coverage report', () => {
    const rows: ReplayRow[] = [
      {
        provider: 'chatgpt',
        file: 'chatgpt/fixture1.json',
        generation: 'v1',
        status: 'complete',
        missingFields: [],
        event: CanonicalEventSchema.parse({
          dedupKey: 'key1',
          provider: 'chatgpt',
          surface: 'web',
          formatGeneration: 'v1',
          ts: '2026-01-01T00:00:00.000Z',
          model: 'gpt-4',
          promptChars: 10,
          responseChars: 20,
          usage: { inputTokens: 100, outputTokens: 50 },
          provenance: { model: '$.model' },
        }),
      },
    ]

    const report = renderCoverageReport(rows)
    // Should only show "1 complete", not "0 partial, 0 failed"
    expect(report).toContain('1 fixture: 1 complete')
    expect(report).not.toContain('0 partial')
    expect(report).not.toContain('0 failed')
  })

  it('should list providers with no fixtures as "no fixtures"', () => {
    const rows: ReplayRow[] = [
      {
        provider: 'chatgpt',
        file: 'chatgpt/fixture1.json',
        generation: 'v1',
        status: 'complete',
        missingFields: [],
        event: CanonicalEventSchema.parse({
          dedupKey: 'key1',
          provider: 'chatgpt',
          surface: 'web',
          formatGeneration: 'v1',
          ts: '2026-01-01T00:00:00.000Z',
          model: 'gpt-4',
          promptChars: 10,
          responseChars: 20,
          usage: { inputTokens: 100, outputTokens: 50 },
          provenance: { model: '$.model' },
        }),
      },
    ]

    const report = renderCoverageReport(rows)

    // chatgpt should have a fixture line
    expect(report).toContain('chatgpt')

    // claude and gemini should show "no fixtures"
    expect(report).toContain('claude  no fixtures')
    expect(report).toContain('gemini  no fixtures')
  })

  it('should render coverage report with deterministic provider order', () => {
    const rows: ReplayRow[] = []
    const report = renderCoverageReport(rows)
    const lines = report.split('\n')

    // PROVIDERS is ['chatgpt', 'claude', 'gemini'] — check order
    expect(lines[0]).toContain('chatgpt')
    expect(lines[1]).toContain('claude')
    expect(lines[2]).toContain('gemini')
  })
})

// ============================================================================
// Part 2: Real fixtures, snapshot isolation
// ============================================================================

describe('replay harness - real fixtures', () => {
  const loadedFixtures = loadFixtures()

  describe.skipIf(loadedFixtures.length === 0)('with real fixtures', () => {
    it('should replay all fixtures with status !== failed', async () => {
      const rows = replayAll(registry, loadedFixtures)

      for (const row of rows) {
        expect(row.status).not.toBe('failed')
      }
    })

    it('should snapshot each fixture result in isolation', async () => {
      const rows = replayAll(registry, loadedFixtures)

      for (const row of rows) {
        if (row.event) {
          // Extract just the filename from "provider/filename.ext"
          const filename = row.file.split('/').pop() || row.file
          const snaphotPath = `__snapshots__/${row.provider}/${filename}.snap.json`

          await expect(JSON.stringify(row.event, null, 2)).toMatchFileSnapshot(snaphotPath)
        }
      }
    })
  })
})

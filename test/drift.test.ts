import { describe, expect, it } from 'vitest'
import { fingerprintRecords, walkPaths } from '../src/fingerprint'
import { buildBaseline, diffAgainstBaseline, renderFindings, PRESENCE_THRESHOLD } from '../src/drift'
import type { Finding } from '../src/drift'
import type { ProviderParser } from '../src/schema'

// ---------------------------------------------------------------------------
// Synthetic fixtures only — no fixture files, no imports from src/parsers.
// ---------------------------------------------------------------------------

/** Minimal synthetic ProviderParser — parse() is never invoked by drift.ts. */
function makeParser(overrides: Partial<ProviderParser>): ProviderParser {
  return {
    provider: 'chatgpt',
    surface: 'web',
    generation: 'v1',
    paths: {},
    fingerprintPaths: [],
    parse: () => {
      throw new Error('not used in drift tests')
    },
    ...overrides,
  }
}

describe('walkPaths', () => {
  it('enumerates root children as $.key, intermediate object paths, and normalizes array indices to [*]', () => {
    const record = {
      usage: { inputTokens: 10, outputTokens: 20 },
      tags: ['a', 'b', 'c'],
    }
    const paths = walkPaths(record)

    // Root children use "$.key".
    expect(paths.has('$.usage')).toBe(true)
    expect(paths.has('$.tags')).toBe(true)

    // Intermediate object node's own path maps to the object value itself.
    expect(paths.get('$.usage')).toEqual([{ inputTokens: 10, outputTokens: 20 }])

    // Leaves under the object.
    expect(paths.get('$.usage.inputTokens')).toEqual([10])
    expect(paths.get('$.usage.outputTokens')).toEqual([20])

    // Array indices normalized to [*], not positional ($.tags[0] etc absent).
    expect(paths.has('$.tags[0]')).toBe(false)
    expect(paths.get('$.tags[*]')).toEqual(['a', 'b', 'c'])

    // The array node's own path maps to the array value itself.
    expect(paths.get('$.tags')).toEqual([['a', 'b', 'c']])
  })
})

describe('fingerprintRecords', () => {
  const records = [
    { usage: { inputTokens: 1 } },
    { usage: { inputTokens: null } },
    { other: 'x' },
  ]

  it('computes presenceRate as fraction of records where the path resolved to >=1 value', () => {
    const fp = fingerprintRecords(records)
    // $.usage present in records 1 and 2 -> 2/3.
    expect(fp.paths['$.usage']?.presenceRate).toBeCloseTo(2 / 3)
    expect(fp.paths['$.usage.inputTokens']?.presenceRate).toBeCloseTo(2 / 3)
  })

  it('computes nullRate as fraction of records where the path was present and all-null', () => {
    const fp = fingerprintRecords(records)
    // $.usage.inputTokens: present in 2 records, null in exactly 1 of them -> 1/3.
    expect(fp.paths['$.usage.inputTokens']?.nullRate).toBeCloseTo(1 / 3)
    // $.usage itself is never null (it's an object both times it's present).
    expect(fp.paths['$.usage']?.nullRate).toBe(0)
  })

  it('unions observed types across records, sorted and joined with "|"', () => {
    const fp = fingerprintRecords(records)
    expect(fp.paths['$.usage.inputTokens']?.type).toBe('null|number')
  })

  it('normalizes array indices to [*] when aggregating across records', () => {
    const fp = fingerprintRecords([{ items: [1, 2] }, { items: [3] }])
    expect(fp.paths['$.items[*]']).toBeDefined()
    expect(fp.paths['$.items[*]']?.type).toBe('number')
    expect(fp.paths['$.items[0]']).toBeUndefined()
  })

  it('records intermediate object paths, not just leaves', () => {
    const fp = fingerprintRecords([{ a: { b: { c: 1 } } }])
    expect(fp.paths['$.a']).toBeDefined()
    expect(fp.paths['$.a.b']).toBeDefined()
    expect(fp.paths['$.a.b.c']).toBeDefined()
  })

  it('is deterministic: paths object is sorted by key and sampleCount reflects record count', () => {
    const fp = fingerprintRecords(records)
    expect(fp.sampleCount).toBe(3)
    expect(Object.keys(fp.paths)).toEqual([...Object.keys(fp.paths)].sort())
  })
})

describe('buildBaseline', () => {
  it('embeds provenance per generation from the registered parsers', () => {
    const parserV1 = makeParser({
      generation: 'v1',
      paths: { 'usage.inputTokens': '$.a.tokens_in' },
    })
    const parserV2 = makeParser({
      generation: 'v2',
      paths: { 'usage.inputTokens': '$.a.nested.tokens_in' },
    })
    const records = [{ a: { tokens_in: 5 } }]
    const baseline = buildBaseline('chatgpt', records, [parserV1, parserV2], '2026-01-01T00:00:00.000Z')

    expect(baseline.provider).toBe('chatgpt')
    expect(baseline.createdAt).toBe('2026-01-01T00:00:00.000Z')
    expect(baseline.fixtureCount).toBe(1)
    expect(baseline.provenance).toEqual({
      v1: { 'usage.inputTokens': '$.a.tokens_in' },
      v2: { 'usage.inputTokens': '$.a.nested.tokens_in' },
    })
    expect(baseline.fingerprint).toEqual(fingerprintRecords(records))
  })
})

describe('diffAgainstBaseline', () => {
  function highFindings(findings: Finding[]) {
    return findings.filter((f) => f.severity === 'high')
  }

  it('flags exactly one HIGH provenance-missing when a provenance path (rate 1.0) is missing, with field+generation named, no duplicate MEDIUM', () => {
    // Baseline: every record has usage.inputTokens present -> presenceRate 1.0.
    const records = [{ usage: { inputTokens: 1 } }, { usage: { inputTokens: 2 } }]
    const parser = makeParser({
      generation: 'v1',
      paths: { 'usage.inputTokens': '$.usage.inputTokens' },
    })
    const baseline = buildBaseline('chatgpt', records, [parser], '2026-01-01T00:00:00.000Z')

    // Payload where usage.inputTokens has vanished entirely (usage object gone).
    const payload = { other: 'x' }
    const findings = diffAgainstBaseline(baseline, payload)

    const provenanceMissing = findings.filter((f) => f.kind === 'provenance-missing')
    expect(provenanceMissing).toHaveLength(1)
    expect(provenanceMissing[0]?.severity).toBe('high')
    expect(provenanceMissing[0]?.field).toBe('usage.inputTokens')
    expect(provenanceMissing[0]?.generation).toBe('v1')
    expect(provenanceMissing[0]?.path).toBe('$.usage.inputTokens')
    expect(provenanceMissing[0]?.detail).toContain('usage.inputTokens')
    expect(provenanceMissing[0]?.detail).toContain('$.usage.inputTokens')
    expect(provenanceMissing[0]?.detail).toContain('v1')

    // No duplicate MEDIUM path-vanished for the same path.
    const vanishedSamePath = findings.filter(
      (f) => f.kind === 'path-vanished' && f.path === '$.usage.inputTokens',
    )
    expect(vanishedSamePath).toHaveLength(0)

    // The parent object $.usage also vanished but is not itself a provenance
    // path, so it should surface as MEDIUM path-vanished exactly once.
    const usageVanished = findings.filter((f) => f.kind === 'path-vanished' && f.path === '$.usage')
    expect(usageVanished).toHaveLength(1)
    expect(usageVanished[0]?.severity).toBe('medium')
  })

  it('flags HIGH provenance-null when a provenance path is present but null', () => {
    const records = [{ usage: { inputTokens: 1 } }, { usage: { inputTokens: 2 } }]
    const parser = makeParser({
      generation: 'v1',
      paths: { 'usage.inputTokens': '$.usage.inputTokens' },
    })
    const baseline = buildBaseline('chatgpt', records, [parser], '2026-01-01T00:00:00.000Z')

    const payload = { usage: { inputTokens: null } }
    const findings = diffAgainstBaseline(baseline, payload)

    const provenanceNull = findings.filter((f) => f.kind === 'provenance-null')
    expect(provenanceNull).toHaveLength(1)
    expect(provenanceNull[0]?.severity).toBe('high')
    expect(provenanceNull[0]?.field).toBe('usage.inputTokens')
    expect(provenanceNull[0]?.generation).toBe('v1')
    expect(provenanceNull[0]?.path).toBe('$.usage.inputTokens')
  })

  it('does NOT flag HIGH when a provenance path has baseline presenceRate below the threshold (rate guard)', () => {
    // usage.inputTokens present in only 1 of 2 records -> presenceRate 0.5.
    const records = [{ usage: { inputTokens: 1 } }, { other: 'x' }]
    const parser = makeParser({
      generation: 'v1',
      paths: { 'usage.inputTokens': '$.usage.inputTokens' },
    })
    const baseline = buildBaseline('chatgpt', records, [parser], '2026-01-01T00:00:00.000Z')
    expect(baseline.fingerprint.paths['$.usage.inputTokens']?.presenceRate).toBeCloseTo(0.5)
    expect(baseline.fingerprint.paths['$.usage.inputTokens']?.presenceRate).toBeLessThan(
      PRESENCE_THRESHOLD,
    )

    const payload = { other: 'y' } // usage.inputTokens missing here too.
    const findings = diffAgainstBaseline(baseline, payload)

    expect(highFindings(findings)).toHaveLength(0)
  })

  it('flags MEDIUM path-vanished for a non-provenance path that disappears (rate >= threshold)', () => {
    const records = [{ meta: { region: 'us' } }, { meta: { region: 'eu' } }]
    const baseline = buildBaseline('chatgpt', records, [], '2026-01-01T00:00:00.000Z')

    const payload = { other: true }
    const findings = diffAgainstBaseline(baseline, payload)

    const vanished = findings.filter((f) => f.kind === 'path-vanished' && f.path === '$.meta')
    expect(vanished).toHaveLength(1)
    expect(vanished[0]?.severity).toBe('medium')
  })

  it('flags LOW path-new for a path present in the payload but absent from the baseline', () => {
    const records = [{ known: 1 }]
    const baseline = buildBaseline('chatgpt', records, [], '2026-01-01T00:00:00.000Z')

    const payload = { known: 1, brandNew: 'surprise' }
    const findings = diffAgainstBaseline(baseline, payload)

    const added = findings.filter((f) => f.kind === 'path-new' && f.path === '$.brandNew')
    expect(added).toHaveLength(1)
    expect(added[0]?.severity).toBe('low')
  })

  it('flags MEDIUM type-changed when a shared path has disjoint observed types (string -> number)', () => {
    const records = [{ model: 'gpt-4' }, { model: 'gpt-4' }]
    const baseline = buildBaseline('chatgpt', records, [], '2026-01-01T00:00:00.000Z')
    expect(baseline.fingerprint.paths['$.model']?.type).toBe('string')

    const payload = { model: 42 }
    const findings = diffAgainstBaseline(baseline, payload)

    const typeChanged = findings.filter((f) => f.kind === 'type-changed' && f.path === '$.model')
    expect(typeChanged).toHaveLength(1)
    expect(typeChanged[0]?.severity).toBe('medium')
  })

  it('does not flag type-changed when the payload value is null (null is compatible with anything)', () => {
    const records = [{ model: 'gpt-4' }, { model: 'gpt-4' }]
    const baseline = buildBaseline('chatgpt', records, [], '2026-01-01T00:00:00.000Z')

    const payload = { model: null }
    const findings = diffAgainstBaseline(baseline, payload)

    const typeChanged = findings.filter((f) => f.kind === 'type-changed' && f.path === '$.model')
    expect(typeChanged).toHaveLength(0)
  })

  it('orders findings high -> medium -> low, then by path within a severity', () => {
    // Construct a baseline + payload that triggers all three severities at once.
    const records = [
      { usage: { inputTokens: 1 }, stable: { region: 'us' }, model: 'gpt-4' },
      { usage: { inputTokens: 2 }, stable: { region: 'eu' }, model: 'gpt-4' },
    ]
    const parser = makeParser({
      generation: 'v1',
      paths: { 'usage.inputTokens': '$.usage.inputTokens' },
    })
    const baseline = buildBaseline('chatgpt', records, [parser], '2026-01-01T00:00:00.000Z')

    // usage.inputTokens missing (HIGH), stable vanished (MEDIUM path-vanished),
    // model type-changed (MEDIUM type-changed), extra field (LOW path-new).
    const payload = { model: 99, extra: 'z' }
    const findings = diffAgainstBaseline(baseline, payload)

    const severities = findings.map((f) => f.severity)
    const highIdx = severities.lastIndexOf('high')
    const mediumIdx = severities.indexOf('medium')
    const lowIdx = severities.indexOf('low')

    expect(severities[0]).toBe('high')
    expect(severities[severities.length - 1]).toBe('low')
    if (highIdx !== -1 && mediumIdx !== -1) expect(highIdx).toBeLessThan(mediumIdx)
    if (mediumIdx !== -1 && lowIdx !== -1) expect(mediumIdx).toBeLessThan(lowIdx)

    // Within a severity, findings are sorted by path.
    const mediumPaths = findings.filter((f) => f.severity === 'medium').map((f) => f.path)
    expect(mediumPaths).toEqual([...mediumPaths].sort())
  })

  it('is deterministic across repeated calls with the same inputs', () => {
    const records = [{ usage: { inputTokens: 1 } }, { usage: { inputTokens: 2 } }]
    const parser = makeParser({
      generation: 'v1',
      paths: { 'usage.inputTokens': '$.usage.inputTokens' },
    })
    const baseline = buildBaseline('chatgpt', records, [parser], '2026-01-01T00:00:00.000Z')
    const payload = { other: 'x' }

    const first = diffAgainstBaseline(baseline, payload)
    const second = diffAgainstBaseline(baseline, payload)
    expect(first).toEqual(second)
  })
})

describe('renderFindings', () => {
  it('renders "no drift detected." for an empty findings list', () => {
    expect(renderFindings([])).toBe('no drift detected.')
  })

  it('renders one line per finding with severity uppercased in brackets, the path, and the field name', () => {
    const findings: Finding[] = [
      {
        severity: 'high',
        kind: 'provenance-missing',
        path: '$.usage.inputTokens',
        field: 'usage.inputTokens',
        generation: 'v1',
        detail: 'usage.inputTokens is read from $.usage.inputTokens (v1) — path missing from payload',
      },
      {
        severity: 'low',
        kind: 'path-new',
        path: '$.brandNew',
        detail: '$.brandNew appears in this payload but was never observed in the baseline',
      },
    ]
    const rendered = renderFindings(findings)
    const lines = rendered.split('\n')

    expect(lines).toHaveLength(2)
    expect(lines[0]).toContain('[HIGH]')
    expect(lines[0]).toContain('$.usage.inputTokens')
    expect(lines[0]).toContain('usage.inputTokens')
    expect(lines[1]).toContain('[LOW]')
    expect(lines[1]).toContain('$.brandNew')
  })
})

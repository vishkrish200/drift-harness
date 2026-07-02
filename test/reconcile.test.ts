import { readFileSync } from 'node:fs'
import { describe, it, expect } from 'vitest'
import {
  reconcile,
  renderReconcileReport,
  type Delivery,
} from '../src/reconcile'
import type { CanonicalEvent } from '../src/schema'

const FIXTURE = new URL('../fixtures/reconcile/demo-deliveries.json', import.meta.url)

/** Small helper to build schema-valid CanonicalEvents inline for tests. */
function makeEvent(overrides: Partial<CanonicalEvent> = {}): CanonicalEvent {
  return {
    dedupKey: 'key-1',
    provider: 'chatgpt',
    surface: 'web',
    formatGeneration: 'web-v1',
    ts: '2026-07-02T20:19:23.000Z',
    model: 'gpt-5-5',
    promptChars: 0,
    responseChars: 3,
    usage: null,
    provenance: {
      'dedupKey.conversationId': '$.response.conversation_id',
      'dedupKey.messageId': '$.response.message.id',
      ts: '$.response.message.create_time',
      model: '$.response.message.metadata.model_slug',
      responseChars: '$.response.message.content.parts[*]',
    },
    ...overrides,
  }
}

function webDelivery(overrides: Partial<CanonicalEvent> = {}, source = 'web'): Delivery {
  return { source, event: makeEvent(overrides) }
}

function apiDelivery(
  overrides: Partial<CanonicalEvent> = {},
  source = 'api',
  authoritative?: boolean,
): Delivery {
  const event = makeEvent({
    surface: 'api',
    formatGeneration: 'v1',
    promptChars: 34,
    usage: { inputTokens: 21, outputTokens: 118 },
    provenance: {
      'dedupKey.conversationId': '$.response.conversation_id',
      'dedupKey.messageId': '$.response.message.id',
      ts: '$.response.message.create_time',
      model: '$.response.message.metadata.model_slug',
      promptChars: '$.request.messages[*].content.parts[*]',
      responseChars: '$.response.message.content.parts[*]',
      'usage.inputTokens': '$.response.message.metadata.usage.input_tokens',
      'usage.outputTokens': '$.response.message.metadata.usage.output_tokens',
    },
    ...overrides,
  })
  const d: Delivery = { source, event }
  if (authoritative !== undefined) d.authoritative = authoritative
  return d
}

describe('reconcile: dedup', () => {
  it('folds two sightings of the same dedupKey into one reconciled event', () => {
    const result = reconcile([webDelivery(), webDelivery()])
    expect(result.events).toHaveLength(1)
    expect(result.deliveryCount).toBe(2)
  })
})

describe('reconcile: backfill', () => {
  it('backfills usage from web(null) -> api(present)', () => {
    const deliveries = [webDelivery(), apiDelivery()]
    const result = reconcile(deliveries)
    expect(result.events).toHaveLength(1)
    const ev = result.events[0]!

    expect(ev.event.usage).toEqual({ inputTokens: 21, outputTokens: 118 })
    expect(ev.event.provenance['usage.inputTokens']).toBeDefined()
    expect(ev.event.provenance['usage.outputTokens']).toBeDefined()
    expect(ev.origins.usage?.source).toBe('api')
    expect(ev.revisions).toBeGreaterThan(0)

    const report = renderReconcileReport(result)
    expect(report).toContain('complete')
  })
})

describe('reconcile: idempotency', () => {
  it('re-applying the same api sighting changes nothing', () => {
    const deliveries = [webDelivery(), apiDelivery()]
    const first = reconcile(deliveries)
    const revisionsBefore = first.events[0]!.revisions
    const conflictsBefore = first.events[0]!.conflicts.length

    const withDuplicate = [...deliveries, apiDelivery()]
    const second = reconcile(withDuplicate)

    expect(second.events[0]!.revisions).toBe(revisionsBefore)
    expect(second.events[0]!.conflicts.length).toBe(conflictsBefore)
  })
})

describe('reconcile: conflict unresolved', () => {
  it('flags an unresolved conflict and keeps the first value', () => {
    const deliveries = [
      webDelivery({ model: 'gpt-5-5' }),
      apiDelivery({ model: 'gpt-4o' }),
    ]
    const result = reconcile(deliveries)
    const ev = result.events[0]!

    const modelConflicts = ev.conflicts.filter((c) => c.field === 'model')
    expect(modelConflicts).toHaveLength(1)
    expect(modelConflicts[0]!.resolvedByAuthority).toBe(false)
    expect(ev.event.model).toBe('gpt-5-5')

    const report = renderReconcileReport(result)
    expect(report).toContain('CONFLICT')
    expect(report).toContain('conflicted')
  })
})

describe('reconcile: conflict resolved by authority', () => {
  it('incoming authoritative value wins over non-authoritative current value', () => {
    const deliveries = [
      webDelivery({ model: 'gpt-5-5' }),
      apiDelivery({ model: 'gpt-4o' }, 'api', true),
    ]
    const result = reconcile(deliveries)
    const ev = result.events[0]!

    expect(ev.event.model).toBe('gpt-4o')
    const modelConflicts = ev.conflicts.filter((c) => c.field === 'model')
    expect(modelConflicts).toHaveLength(1)
    expect(modelConflicts[0]!.resolvedByAuthority).toBe(true)
    expect(modelConflicts[0]!.keptValue).toBe('gpt-4o')
    expect(modelConflicts[0]!.rejectedValue).toBe('gpt-5-5')
  })
})

describe('reconcile: provider mismatch', () => {
  it('flags a provider conflict and does not merge fields across providers', () => {
    const deliveries: Delivery[] = [
      webDelivery({ provider: 'chatgpt' }),
      { source: 'other', event: makeEvent({ provider: 'claude', model: 'claude-x', usage: null }) },
    ]
    const result = reconcile(deliveries)
    expect(result.events).toHaveLength(1)
    const ev = result.events[0]!

    const providerConflicts = ev.conflicts.filter((c) => c.field === 'provider')
    expect(providerConflicts).toHaveLength(1)
    expect(providerConflicts[0]!.resolvedByAuthority).toBe(false)
    expect(ev.provider).toBe('chatgpt')
    expect(ev.event.model).toBe('gpt-5-5') // not overwritten by the claude sighting
  })
})

describe('reconcile: determinism', () => {
  it('produces deep-equal results across repeated calls', () => {
    const deliveries = [
      webDelivery(),
      apiDelivery(),
      apiDelivery(),
      webDelivery({ dedupKey: 'key-2' }),
    ]
    const first = reconcile(deliveries)
    const second = reconcile(deliveries)
    expect(second).toEqual(first)
  })
})

describe('reconcile: demo fixture', () => {
  it('reconciles the demo deliveries into the expected end state', () => {
    const deliveries = JSON.parse(readFileSync(FIXTURE, 'utf8')) as Delivery[]
    const result = reconcile(deliveries)

    expect(result.events).toHaveLength(2)

    const aaa = result.events.find((e) => e.dedupKey === 'demo-aaa-0001')!
    const bbb = result.events.find((e) => e.dedupKey === 'demo-bbb-0002')!
    expect(aaa).toBeDefined()
    expect(bbb).toBeDefined()

    // demo-aaa-0001: usage backfilled from api, then a model conflict from billing
    expect(aaa.event.usage).toEqual({ inputTokens: 21, outputTokens: 118 })
    expect(aaa.conflicts.some((c) => c.field === 'model' && !c.resolvedByAuthority)).toBe(true)

    const report = renderReconcileReport(result)
    const aaaStatus = report.split('\n').find((l) => l.startsWith(aaa.dedupKey.slice(0, 8)))
    expect(aaaStatus).toContain('conflicted')

    // demo-bbb-0002: web only, usage still null
    expect(bbb.event.usage).toBeNull()
    const bbbStatus = report.split('\n').find((l) => l.startsWith(bbb.dedupKey.slice(0, 8)))
    expect(bbbStatus).toContain('awaiting-usage')
  })
})

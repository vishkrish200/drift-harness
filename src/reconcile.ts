import type { CanonicalEvent, Provider, Usage } from './schema'

// ---------------------------------------------------------------------------
// Reconciler: many partial sightings of one activity -> one revisable event.
//
// The canonical event is born incomplete. The same conversation is seen from
// different surfaces at different times — the browser sighting carries no token
// usage, the API sighting (arriving later) does — and every source redelivers
// at least once. Storing each sighting separately double-counts; overwriting
// blindly loses facts or asserts wrong ones. So we fold sightings, in arrival
// order, onto a stable key (dedupKey), keeping ONE event that stays revisable
// while the delivery log stays append-only.
//
// The merge is provenance-driven, reusing the parser's own honesty signal: a
// field is "known" iff it appears in that event's provenance. usage: null with
// no usage provenance means "not known yet" (backfillable); usage present with
// provenance means "known" (a differing later value is a CONFLICT, not an
// overwrite).
//
// Rules (pinned — the demo/tests depend on them):
//   dedup      sightings with the same dedupKey fold into one event.
//   backfill   a field unknown in the current event and known in the incoming
//              sighting is filled; its provenance + origin are recorded.
//   idempotent re-applying an identical sighting changes nothing (no double
//              count, no revision bump) — every source redelivers.
//   conflict   a field known in BOTH with DIFFERENT values is flagged, not
//              silently overwritten — unless the incoming delivery is marked
//              authoritative, which wins and is recorded. "Better a flagged
//              conflict than a confidently wrong number."
// ---------------------------------------------------------------------------

/** One sighting: a parsed event, the source it came from, and whether that
 *  source is authoritative (its values win conflicts). Arrival order is the
 *  order of the deliveries array. */
export type Delivery = {
  source: string
  authoritative?: boolean
  event: CanonicalEvent
}

/** Which delivery filled a given field (for the audit trail). */
export type FieldOrigin = {
  source: string
  /** index into the deliveries array */
  deliveryIndex: number
}

export type Conflict = {
  field: string
  keptValue: unknown
  rejectedValue: unknown
  keptSource: string
  rejectedSource: string
  /** true when the incoming (authoritative) value replaced the prior one */
  resolvedByAuthority: boolean
}

/** The folded, revisable event plus its audit trail. */
export type ReconciledEvent = {
  dedupKey: string
  provider: Provider
  /** the best-known canonical event so far (identity fields from the first
   *  sighting; usage/model/chars/ts backfilled as sightings arrive) */
  event: CanonicalEvent
  /** how many times a field was actually filled or replaced */
  revisions: number
  /** distinct sources that contributed, in first-seen order */
  sources: string[]
  /** mergeable field -> which delivery established its current value */
  origins: Record<string, FieldOrigin>
  conflicts: Conflict[]
}

export type ReconcileResult = {
  /** one entry per distinct dedupKey, in first-seen order */
  events: ReconciledEvent[]
  deliveryCount: number
}

// The canonical fields the reconciler folds. Identity fields (provider,
// surface, formatGeneration, dedupKey) are NOT folded — they seed from the
// first sighting. usage is the marquee late-arriving fact.
// ponytail: surface/formatGeneration kept from the first sighting and the full
// contributing set lives in `sources`; a per-surface breakdown is a later
// refinement, not needed to demonstrate dedup + backfill + conflict.
export const MERGEABLE_FIELDS = ['ts', 'model', 'promptChars', 'responseChars', 'usage'] as const

/**
 * Fold deliveries (in array order) into one ReconciledEvent per dedupKey.
 *
 * A field is "known" on an event iff it is present in event.provenance. On each
 * incoming sighting, for every MERGEABLE_FIELD known in the incoming event:
 *  - if unknown in the current event  -> backfill (copy value + provenance
 *    entry; record origin; revisions++).
 *  - if known and equal              -> no-op (idempotent).
 *  - if known and different          -> conflict. If the incoming delivery is
 *    authoritative and the current origin was not, the incoming value wins
 *    (replace value + provenance + origin; revisions++; resolvedByAuthority
 *    true). Otherwise keep the current value and record the conflict.
 *
 * Deterministic and pure. Deliveries whose dedupKey matches but whose provider
 * differs are a data bug: record a conflict on a synthetic "provider" field and
 * keep the first provider (do not merge across providers).
 */
/** Provenance key(s) that make a MERGEABLE_FIELD "known" on an event. */
function provenanceKeysFor(field: (typeof MERGEABLE_FIELDS)[number]): string[] {
  if (field === 'usage') return ['usage.inputTokens', 'usage.outputTokens']
  return [field]
}

/** Is `field` known on `event` per the provenance-is-truth rule? */
function isKnown(event: CanonicalEvent, field: (typeof MERGEABLE_FIELDS)[number]): boolean {
  const keys = provenanceKeysFor(field)
  if (!keys.every((k) => k in event.provenance)) return false
  if (field === 'usage') return event.usage !== null
  return true
}

function fieldsEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    return JSON.stringify(a) === JSON.stringify(b)
  }
  return false
}

function getFieldValue(event: CanonicalEvent, field: (typeof MERGEABLE_FIELDS)[number]): unknown {
  if (field === 'usage') return event.usage
  return event[field]
}

function setFieldValue(
  event: CanonicalEvent,
  field: (typeof MERGEABLE_FIELDS)[number],
  value: unknown,
): void {
  if (field === 'usage') {
    event.usage = structuredClone(value) as Usage | null
  } else if (field === 'ts') {
    event.ts = value as string
  } else if (field === 'model') {
    event.model = value as string
  } else if (field === 'promptChars') {
    event.promptChars = value as number
  } else if (field === 'responseChars') {
    event.responseChars = value as number
  }
}

function copyProvenance(
  target: CanonicalEvent,
  source: CanonicalEvent,
  field: (typeof MERGEABLE_FIELDS)[number],
): void {
  for (const key of provenanceKeysFor(field)) {
    const v = source.provenance[key]
    if (v !== undefined) target.provenance[key] = v
  }
}

export function reconcile(deliveries: Delivery[]): ReconcileResult {
  const events: ReconciledEvent[] = []
  const byKey = new Map<string, ReconciledEvent>()

  deliveries.forEach((delivery, deliveryIndex) => {
    const { source, event, authoritative } = delivery
    const existing = byKey.get(event.dedupKey)

    if (!existing) {
      const seeded: ReconciledEvent = {
        dedupKey: event.dedupKey,
        provider: event.provider,
        event: structuredClone(event),
        revisions: 0,
        sources: [source],
        origins: {},
        conflicts: [],
      }
      for (const field of MERGEABLE_FIELDS) {
        if (isKnown(event, field)) {
          seeded.origins[field] = { source, deliveryIndex }
        }
      }
      byKey.set(event.dedupKey, seeded)
      events.push(seeded)
      return
    }

    if (!existing.sources.includes(source)) {
      existing.sources.push(source)
    }

    if (existing.provider !== event.provider) {
      existing.conflicts.push({
        field: 'provider',
        keptValue: existing.provider,
        rejectedValue: event.provider,
        keptSource: existing.origins.provider?.source ?? existing.sources[0]!,
        rejectedSource: source,
        resolvedByAuthority: false,
      })
      return
    }

    for (const field of MERGEABLE_FIELDS) {
      if (!isKnown(event, field)) continue

      const incomingValue = getFieldValue(event, field)

      if (!isKnown(existing.event, field)) {
        // backfill
        setFieldValue(existing.event, field, incomingValue)
        copyProvenance(existing.event, event, field)
        existing.origins[field] = { source, deliveryIndex }
        existing.revisions++
        continue
      }

      const currentValue = getFieldValue(existing.event, field)
      if (fieldsEqual(currentValue, incomingValue)) {
        // idempotent no-op
        continue
      }

      // conflict
      const currentOrigin = existing.origins[field]
      const currentWasAuthoritative =
        currentOrigin !== undefined &&
        deliveries[currentOrigin.deliveryIndex]?.authoritative === true

      if (authoritative === true && !currentWasAuthoritative) {
        // incoming wins
        existing.conflicts.push({
          field,
          keptValue: incomingValue,
          rejectedValue: currentValue,
          keptSource: source,
          rejectedSource: currentOrigin?.source ?? existing.sources[0]!,
          resolvedByAuthority: true,
        })
        setFieldValue(existing.event, field, incomingValue)
        copyProvenance(existing.event, event, field)
        existing.origins[field] = { source, deliveryIndex }
        existing.revisions++
      } else {
        existing.conflicts.push({
          field,
          keptValue: currentValue,
          rejectedValue: incomingValue,
          keptSource: currentOrigin?.source ?? existing.sources[0]!,
          rejectedSource: source,
          resolvedByAuthority: false,
        })
      }
    }
  })

  return { events, deliveryCount: deliveries.length }
}

/**
 * Plain-text report. Per event, one line:
 *   <shortKey> <provider> [complete|awaiting-usage|conflicted] sources=a,b
 * followed by indented lines for backfilled fields and any conflicts, e.g.
 *   backfilled usage from api (delivery 2)
 *   CONFLICT model: kept "gpt-5-5" (web) over "gpt-4o" (api)
 * status: conflicted if any conflicts; else awaiting-usage if usage is null;
 * else complete.
 */
function shortKey(dedupKey: string): string {
  return dedupKey.slice(0, 8)
}

export function renderReconcileReport(result: ReconcileResult): string {
  if (result.events.length === 0) return 'no deliveries.'

  const lines: string[] = []
  for (const ev of result.events) {
    const status =
      ev.conflicts.length > 0 ? 'conflicted' : ev.event.usage === null ? 'awaiting-usage' : 'complete'
    lines.push(`${shortKey(ev.dedupKey)} ${ev.provider} [${status}] sources=${ev.sources.join(',')}`)

    // The seed delivery is the one with the smallest deliveryIndex among this
    // event's origins (it establishes whichever fields it already knew). Any
    // origin at a later delivery index reflects a backfill.
    const originEntries = Object.entries(ev.origins)
    const seedIndex =
      originEntries.length > 0 ? Math.min(...originEntries.map(([, o]) => o.deliveryIndex)) : -1

    for (const [field, origin] of originEntries) {
      if (origin.deliveryIndex !== seedIndex) {
        lines.push(`  backfilled ${field} from ${origin.source} (delivery ${origin.deliveryIndex})`)
      }
    }

    for (const conflict of ev.conflicts) {
      lines.push(
        `  CONFLICT ${conflict.field}: kept ${JSON.stringify(conflict.keptValue)} (${conflict.keptSource}) over ${JSON.stringify(conflict.rejectedValue)} (${conflict.rejectedSource})`,
      )
    }
  }
  return lines.join('\n')
}

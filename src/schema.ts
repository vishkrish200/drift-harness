import { z } from 'zod'

// ---------------------------------------------------------------------------
// Canonical event schema — the single shape every parser emits.
// ---------------------------------------------------------------------------

export const PROVIDERS = ['chatgpt', 'claude', 'gemini'] as const
export const ProviderSchema = z.enum(PROVIDERS)
export type Provider = z.infer<typeof ProviderSchema>

export const SurfaceSchema = z.enum(['web', 'api', 'desktop'])
export type Surface = z.infer<typeof SurfaceSchema>

export const UsageSchema = z.object({
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
})
export type Usage = z.infer<typeof UsageSchema>

export const CanonicalEventSchema = z.object({
  /** Stable across re-captures of the same event (derived from payload ids). */
  dedupKey: z.string().min(1),
  provider: ProviderSchema,
  surface: SurfaceSchema,
  /** Which payload format this was parsed as ("v1", "v2") — set from the parser. */
  formatGeneration: z.string().min(1),
  /** ISO 8601. */
  ts: z.string().datetime(),
  model: z.string().min(1),
  promptChars: z.number().int().nonnegative(),
  responseChars: z.number().int().nonnegative(),
  /** null = this capture genuinely carries no usage (and provenance omits it). */
  usage: UsageSchema.nullable(),
  /**
   * Extracted field -> the JSON path in the raw payload it was actually read
   * from. Load-bearing: `baseline` persists these per generation, and `check`
   * escalates a null/missing read at any of them to highest severity. A field
   * that could not be read gets a default value AND is omitted here — that
   * omission is what the replay coverage report and drift detector key off.
   */
  provenance: z.record(z.string()),
})
export type CanonicalEvent = z.infer<typeof CanonicalEventSchema>

// ---------------------------------------------------------------------------
// Parser contract
// ---------------------------------------------------------------------------

/** Canonical field name -> dollar-dot JSON path (see jsonpath.ts) in the raw payload. */
export type FieldPaths = Record<string, string>

export interface ProviderParser {
  provider: Provider
  surface: Surface
  generation: string
  /**
   * Every JSON path this parser reads, keyed by the canonical field it feeds.
   * Single source of truth: parse() reads through these, the event's
   * provenance is the subset that resolved, `baseline` persists them, and
   * `check` flags null/missing at any of them as HIGH severity.
   */
  paths: FieldPaths
  /**
   * Structural markers identifying this generation (dispatch). A payload
   * matches when ALL of these resolve to a present value. Generations of the
   * same provider must be mutually exclusive on at least one marker.
   */
  fingerprintPaths: string[]
  /**
   * Lenient by design: NEVER throws on structural drift. A missing read
   * becomes a default (usage -> null, chars -> 0, model -> "unknown",
   * ts -> epoch) and is omitted from provenance. That silence is the failure
   * mode this repo demonstrates — `check` is what makes it loud.
   * Must be pure and deterministic: no clock, no randomness.
   */
  parse(payload: unknown): CanonicalEvent
}

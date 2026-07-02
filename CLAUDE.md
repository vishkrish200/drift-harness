# drift-harness

Parser reliability system for AI-tool network payloads. A job-application
artifact for a founding-engineer role at Oximy — it demonstrates the "parser
that breaks in silence" machinery, not just parsers.

## What this proves
The product is only as accurate as its worst-maintained parser. The failure
mode we recreate: a vendor ships a UI refresh, a field moves three levels
deeper, nothing throws, the field reads null, and that tool's cost silently
goes to zero on every dashboard. This repo catches that drift the day it ships.

## Scope — read before adding anything
- Build: canonical event schema, per-provider parsers, structural drift
  detector, replay harness, format-generation dispatch, a CLI, a fixture corpus.
- Do NOT build: cost math, identity resolution, a dashboard/UI, a database,
  auth, or any network capture code. Fixtures are captured manually and committed.
- Target proportion: ~20% parsers, ~80% machinery. The machinery is the point.

## Stack
- TypeScript, Node. zod for the schema. vitest for tests/snapshots.
- Small CLI (commander or a plain arg switch): `baseline`, `check`, `replay`, `mutate`.
- No heavy frameworks. Keep dependencies minimal.

## Core types
CanonicalEvent: dedupKey, provider, surface (web|api|desktop), formatGeneration,
ts, model, promptChars, responseChars, usage {inputTokens, outputTokens} | null,
provenance (Record<string,string> mapping each extracted field -> the JSON path
it was read from). Provenance is load-bearing: it's what makes drift detection
targeted rather than generic.

## Components
1. Fixtures: committed real payloads per provider (chatgpt, claude, gemini),
   sanitized. Payloads may be token-by-token SSE deltas — reassemble into one
   record before parsing.
2. Parsers: one per provider, payload -> CanonicalEvent, populating provenance.
3. Drift detector: fingerprint a corpus as path -> {type, presenceRate, nullRate}.
   `baseline` writes it; `check <payload>` diffs and flags vanished paths, new
   paths, type changes, and — highest severity — null/missing reads on any path
   in a parser's provenance map.
4. Replay harness: `replay` runs all parsers over all fixtures, snapshot-tests
   output (a change to parser A must not alter B's snapshots), and prints a
   coverage report (complete/partial/failed per provider).
5. Dispatch: `mutate` produces a v2 fixture (move usage 3 levels deeper, rename
   a key). Fingerprint-match classifies generation and routes to the right
   parser version, both live at once.

## Definition of done
`README.md` opens with the failure-mode demo: naive parse of the mutated payload
emits `usage: null` and exits 0; `check` on the same payload prints a drift alert
naming the missing provenance path. That side-by-side is the pitch.

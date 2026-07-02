# drift-harness

Parser reliability machinery for AI-tool network payloads. The product this
supports is only as accurate as its worst-maintained parser — and parsers for
vendor payloads don't break loudly, they break **in silence**.

Two layers: **drift detection** (a vendor moves a field, the parser silently
reads null, `check` names the exact break) and a **reconciler** (the same
activity arrives from several surfaces at different times and must fold into one
revisable event on a stable key without double-counting). Both run on real,
sanitized captures from ChatGPT, Claude, and Gemini.

## The failure mode, live

The OpenAI API returns token usage at `metadata.usage`. A vendor refresh moves
that block three levels deeper and renames its keys. Nothing throws. Watch
(`api-chat-v1.json` is the usage-bearing server-API fixture):

```console
$ npx tsx src/cli.ts mutate fixtures/chatgpt/api-chat-v1.json
fixtures/chatgpt/api-chat-v1.v2.json: a field moved / a key renamed — and nothing threw.
```

**The naive parse succeeds.** Exit 0, valid event, and the tool's cost silently
goes to zero on every dashboard:

```console
$ npx tsx src/cli.ts parse fixtures/chatgpt/api-chat-v1.v2.json chatgpt/v1
{
  "model": "gpt-4o",
  "promptChars": 92,
  "responseChars": 622,
  "usage": null,          ← the bug. no error, no log line, nothing.
  ...
}
$ echo $?
0
```

**`check` on the same payload names the exact break** — which canonical field,
read from which JSON path, by which generation. Naming the generation
(`chatgpt/v1`) checks the payload against the format it's *supposed* to be,
since a drifted payload often no longer classifies as its own:

```console
$ npx tsx src/cli.ts check fixtures/chatgpt/api-chat-v1.v2.json chatgpt/v1
[HIGH] $.response.message.metadata.usage.input_tokens — usage.inputTokens: usage.inputTokens is read from $.response.message.metadata.usage.input_tokens (v1) — path missing from payload
[HIGH] $.response.message.metadata.usage.output_tokens — usage.outputTokens: usage.outputTokens is read from $.response.message.metadata.usage.output_tokens (v1) — path missing from payload
[LOW] $.response.message.metadata.client_telemetry.aggregate.tokens.usage.prompt_tokens — appears in this payload but was never observed in the baseline
...
$ echo $?
1
```

That side-by-side is the whole repo. The LOW findings even point at where the
field went. And once a v2 parser is registered, dispatch routes the new format
automatically — both generations live at once:

```console
$ npx tsx src/cli.ts parse fixtures/chatgpt/api-chat-v1.v2.json
classified as chatgpt/api/v2
  "usage": { "inputTokens": 21, "outputTokens": 118 }
```

### The same bug, found in a real capture

We captured a live `chatgpt.com` web payload (`web-chat-v1.json`) and it shows
the failure mode already happened in the wild: **the web surface no longer
exposes token usage at all.** Any dashboard reading usage from ChatGPT web has
silently gone to zero. The web parser records that honestly — `usage: null`
with no usage path in its provenance (the "never had it" case) — while the
usage-bearing API fixture and its `metadata.usage` provenance stand as the
contract a real cost pipeline would hold ChatGPT to. Same provider, two
surfaces, both live; dispatch routes by which usage marker is present.

## Why this catches drift when generic diffing doesn't

Every parser emits a `CanonicalEvent` whose **provenance** maps each extracted
field to the JSON path it was actually read from:

```json
"provenance": {
  "usage.inputTokens": "$.response.message.metadata.usage.input_tokens",
  "model": "$.response.message.metadata.model_slug"
}
```

`baseline` fingerprints the fixture corpus (every path → type, presenceRate,
nullRate) **and** persists each parser generation's provenance map. `check`
then diffs a payload against both:

| Severity | Meaning |
|---|---|
| **HIGH** | a path some parser reads a field from is missing/null — the silent-zero bug |
| MEDIUM | a reliably-present path vanished, or a type changed |
| LOW | a new path appeared (usually where the field moved) |

Two guards keep it honest: HIGH only fires for paths with baseline
presenceRate ≥ 0.9 (so legitimately-flaky paths — e.g. `request.*` absent from
SSE-only captures — don't cry wolf), and a provider that genuinely never emits
usage simply has no usage provenance, so "never had it" is distinguishable
from "had it, lost it."

## Commands

```console
npx tsx src/cli.ts parse <file> [provider/generation]   # naive parse; ALWAYS exits 0 (that's the bug)
npx tsx src/cli.ts baseline [provider]                  # fixture corpus -> baselines/<provider>.json (skips *.v2.json)
npx tsx src/cli.ts check <file> [provider[/generation]] # diff against baseline; naming the generation is
                                                        #   the sharper check; exit 1 on HIGH drift
npx tsx src/cli.ts replay                               # all parsers x all fixtures (skips *.v2.json)
npx tsx src/cli.ts mutate <file> [provider]             # fabricate the vendor's next UI refresh as *.v2.json
```

Naming the generation matters on a provider that emits several formats at
once: a drifted payload often no longer classifies as its own generation, so
`check <file> claude/v1-conversation` compares against the format you *expect*
rather than letting classification chase a moved target. It also sidesteps
cross-format dilution — a path load-bearing in one format isn't averaged below
the alert threshold by the sibling formats that never carry it.

`replay` prints honest coverage — the SSE capture legitimately lacks the
request half, so promptChars is reported missing, not papered over:

```console
$ npx tsx src/cli.ts replay
chatgpt  4 fixtures: 2 complete, 2 partial
  chatgpt/api-chat-v1.sse.txt [v1] partial — missing: promptChars
  chatgpt/web-chat-v1.sse.txt [web-v1] partial — missing: model, promptChars
claude  2 fixtures: 2 complete
gemini  1 fixture: 1 complete
```

The real ChatGPT web stream (`web-chat-v1.sse.txt`) is honestly partial: its
`delta_encoding: v1` frames carry neither the prompt nor `model_slug` (that
lives on the conversation endpoint), so both degrade to defaults with no
provenance rather than being invented.

## The claude parsers: real captures, and two truths the schema has to carry

`fixtures/claude/` holds real claude.ai payloads (captured from a live session,
sanitized in place — values swapped, no key ever deleted or renamed). They
demonstrate two things the chatgpt stubs can't:

- **Two concurrently-live formats, same provider.** The conversation GET JSON
  and the completion SSE stream are different shapes emitted by the same
  product at the same time. They're registered as separate generations
  (`v1-conversation`, `v1-stream`) and dispatch routes between them
  structurally — the same machinery that handles a vendor refresh handles
  this for free. Claude's SSE is delta-based (unlike ChatGPT's snapshot
  streams), so the loader sniffs the frame shape and reconstructs the at-rest
  content block from the deltas.
- **"Never had it" vs "had it, lost it."** claude.ai web payloads carry no
  token usage anywhere, in either format. Neither parser declares a `usage.*`
  path, so `usage: null` with no usage provenance is the *recorded truth* —
  and `check` will never confuse it with a drifted-away usage field, because
  drift severity keys off provenance, not off nulls.

Both formats carry the assistant message uuid, so both parsers derive
`dedupKey` from it alone: the same exchange captured through either format
dedupes to the same key (asserted in `test/claude.test.ts`).

## The gemini parser: the strongest case for provenance

`fixtures/gemini/` holds a real, sanitized capture of Gemini's `batchexecute`
StreamGenerate RPC — Google's `)]}'`-prefixed, length-delimited stream of
stringified-JSON-in-JSON, reassembled to its final snapshot before parsing
(`src/batchexecute.ts`, wired into the loader exactly like the SSE path). The
reassembled record is a **positional array with no field names**:

```
response[1][1]        = the response id      ("r_...")
response[4][0][1][0]  = the model's reply text
```

Nothing here is self-describing. If Google reindexes an array, a field moves
with **zero surface signal** — no renamed key to notice, no type change, just
`[4][0][1][0]` quietly reading null. That's the silent-zero bug in its purest
form, and the recorded provenance path is the only thing that can name it.
Gemini web also carries no token usage, no model id, and no timestamp in the
response, so the parser declares none of those paths — three more honest
"never had it" absences rather than drift.

## The same demo, on every provider's real capture

`mutate` fabricates each vendor's plausible next refresh from a real capture,
and `check` catches all three — each a different *kind* of silent break:

```console
# chatgpt: usage moves three levels deeper + keys renamed (server-API surface)
$ npx tsx src/cli.ts mutate fixtures/chatgpt/api-chat-v1.json
$ npx tsx src/cli.ts check fixtures/chatgpt/api-chat-v1.v2.json chatgpt/v1
[HIGH] $.response.message.metadata.usage.input_tokens — usage.inputTokens: ... path missing from payload
[HIGH] $.response.message.metadata.usage.output_tokens — usage.outputTokens: ... path missing from payload

# claude: an API renames chat_messages -> messages
$ npx tsx src/cli.ts mutate fixtures/claude/web-chat-v1.json
$ npx tsx src/cli.ts check fixtures/claude/web-chat-v1.v2.json claude/v1-conversation
[HIGH] $.response.chat_messages[1].content[*].text — responseChars: ... path missing from payload

# gemini: a new field shifts the positional array by one index
$ npx tsx src/cli.ts mutate fixtures/gemini/web-chat-v1.batchexecute.txt
$ npx tsx src/cli.ts check fixtures/gemini/web-chat-v1.v2.json
[HIGH] $.response[4][0][1][0] — responseChars: ... path missing from payload
```

In every case the naive parse still exits 0 with a silently-zeroed field; the
provenance path is what turns that silence into a named alert. (The `*.v2.json`
artifacts are gitignored — regenerate them with `mutate` as shown.)

## Late facts, one revisable event: `reconcile`

The canonical event is born incomplete. The same conversation is seen from
different surfaces at different times — the browser sighting carries no token
usage, the API sighting arrives hours later *with* it — and every source
redelivers at least once. Store each sighting and you double-count (a
contract-ending bug in an ROI tool); overwrite blindly and you lose facts or
assert wrong ones.

`reconcile` folds sightings, in arrival order, onto the `dedupKey` — making that
key (which the parsers already compute) load-bearing. One event per key, filled
in as news arrives:

```console
$ npx tsx src/cli.ts reconcile fixtures/reconcile/demo-deliveries.json
demo-aaa chatgpt [conflicted] sources=web,api,billing
  backfilled promptChars from api (delivery 1)
  backfilled usage from api (delivery 1)
  CONFLICT model: kept "gpt-5-5" (web) over "gpt-4o" (billing)
demo-bbb chatgpt [awaiting-usage] sources=web
$ echo $?
1
```

The rules are the same honesty stance as the drift side:
- **dedup** — sightings sharing a `dedupKey` fold into one event, never two.
- **backfill** — a field *unknown* in the current event (absent from its
  provenance) is filled by a later sighting that knows it; the fill's source and
  delivery index are recorded. `usage: null` → the API's numbers, in place.
- **idempotent** — re-applying an identical sighting changes nothing (sources
  redeliver constantly; this is what stops the double-count).
- **conflict** — two sightings that both *know* a field but disagree are
  **flagged, not silently overwritten** — unless a delivery is marked
  authoritative, which wins and is logged. Better a flagged conflict than a
  confidently wrong number.

Provenance does double duty: on the parser side it says *where* a field was
read; here it says *whether* a field is known at all, which is exactly the
signal backfill and conflict-detection need. `awaiting-usage` is an honest
status, not a zero — the same "never had it vs. lost it" distinction, now across
time instead of across surfaces.

## Layout

```
src/schema.ts        canonical event (zod) + the ProviderParser contract
src/jsonpath.ts      the one shared primitive: $.a.b[*].c reads/walks
src/sse.ts           token-by-token SSE deltas -> one record before parsing
src/parsers/         chatgpt api v1+v2 & real web, claude conv+stream, gemini batchexecute
src/batchexecute.ts  gemini's )]}'-prefixed chunk stream -> one record
src/delta-sse.ts     chatgpt's delta_encoding v1 op-log stream -> one record
src/fingerprint.ts   corpus -> path -> {type, presenceRate, nullRate}
src/drift.ts         baseline build + severity-ranked diff
src/dispatch.ts      structural fingerprint match -> parser generation routing
src/mutate.ts        deterministic drift fabrication, per provider
src/replay.ts        every parser x every fixture + coverage report
src/reconcile.ts     partial sightings -> one revisable event on dedupKey
.github/workflows/   CI: typecheck + tests + replay on every push
test/                82 tests; one snapshot FILE per fixture, so a change to
                     parser A physically cannot alter parser B's snapshots
```

Four wire formats reassemble to one record before any parser runs: growing
JSON snapshots (`sse.ts`), Claude's `content_block_delta` stream (`sse.ts`),
Gemini's `batchexecute` chunk stream (`batchexecute.ts`), and ChatGPT's
`delta_encoding: v1` op log (`delta-sse.ts`). `loadSseFixture` sniffs the frame
shape and routes; parsers never see a delta.

## Run it

```console
npm install
npm test          # 82 tests
npm run typecheck
npm run drift -- baseline   # (re)build baselines from the fixture corpus
```

Baselines are committed. Drift artifacts (`*.v2.json`) are gitignored — the
demo above regenerates them with `mutate` in one command.

## Adding a provider

Drop sanitized captures in `fixtures/<provider>/` (`.json`, `.sse.txt` for SSE
streams, or `.batchexecute.txt` for Google's chunked RPC), declare a
`FieldPaths` map + `fingerprintPaths` in `src/parsers/<provider>.ts` following
`chatgpt.ts`, register it in `parsers/index.ts`, run `baseline`. The detector,
dispatch, replay, and snapshot isolation all come for free — the machinery is
the point.

## Deliberate non-scope

No cost math, no identity resolution, no dashboard, no database, no capture
code (fixtures are captured manually and committed). The claude and gemini
fixtures and the chatgpt `web-chat-v1.json` are real sanitized captures; the
chatgpt `api-chat-v1.*` fixtures are hand-written in the real envelope shape to
stand in for the usage-bearing server API (which the web surface no longer
exposes — see the opener).

Known ceiling, on purpose: `check` without a generation diffs against the
whole-provider fingerprint, which dilutes per-path rates on multi-format
providers; name the generation (`check <file> <provider>/<generation>`) for the
undiluted, correct check.

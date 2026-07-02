import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { PROVIDERS, type Provider } from './schema'
import { registry } from './parsers'
import { loadSseFixture } from './sse'
import { loadBatchexecuteFixture } from './batchexecute'
import { fingerprintRecords } from './fingerprint'
import { buildBaseline, diffAgainstBaseline, diffAgainstGeneration, renderFindings, type Baseline } from './drift'
import { classify } from './dispatch'
import { mutations } from './mutate'
import { loadFixtures, replayAll, renderCoverageReport } from './replay'
import { reconcile, renderReconcileReport, type Delivery } from './reconcile'

const BASELINE_DIR = 'baselines'

const USAGE = `drift-harness — parser reliability for AI-tool network payloads

usage:
  drift parse <file> [provider/generation]   naive parse; ALWAYS exits 0 (that's the bug)
  drift baseline [provider]                  fingerprint fixture corpus -> baselines/<provider>.json
                                             (skips *.v2.json — mutated fixtures simulate the future)
  drift check <file> [provider[/generation]] diff payload against baseline; naming the generation is
                                             the sharper check on multi-format providers. exit 1 on HIGH drift
  drift replay                               all parsers x all fixtures (skips *.v2.json); coverage; exit 1 on failures
  drift mutate <file> [provider]             write the vendor's next UI refresh as <name>.v2.json
  drift reconcile <deliveries.json>          fold partial sightings onto dedupKey; backfill late facts;
                                             flag conflicts; exit 1 on an unresolved conflict
`

function loadPayload(file: string): unknown {
  const text = readFileSync(file, 'utf8')
  if (file.endsWith('.batchexecute.txt')) return loadBatchexecuteFixture(text)
  if (file.endsWith('.sse.txt')) return loadSseFixture(text)
  return JSON.parse(text)
}

function asProvider(s: string): Provider {
  if ((PROVIDERS as readonly string[]).includes(s)) return s as Provider
  throw new Error(`unknown provider "${s}" (expected ${PROVIDERS.join('|')})`)
}

/** provider from explicit arg, else from structural classification. */
function resolveProvider(payload: unknown, explicit?: string): Provider {
  if (explicit) return asProvider(explicit)
  const c = classify(payload, registry)
  if (c.parser) return c.parser.provider
  throw new Error(
    'payload did not classify as any registered generation; pass a provider explicitly',
  )
}

function cmdParse(file: string, forced?: string): number {
  const payload = loadPayload(file)
  let parser
  if (forced) {
    const [prov, gen] = forced.split('/')
    parser = registry.find((p) => p.provider === prov && p.generation === gen)
    if (!parser) throw new Error(`no registered parser "${forced}"`)
    console.error(`parsing with ${parser.provider}/${parser.surface}/${parser.generation} (forced)`)
  } else {
    const c = classify(payload, registry)
    if (!c.parser) throw new Error(`unclassifiable payload: ${c.reason}`)
    parser = c.parser
    console.error(
      `classified as ${parser.provider}/${parser.surface}/${parser.generation}`,
    )
  }
  console.log(JSON.stringify(parser.parse(payload), null, 2))
  return 0 // the point: a silently degraded parse still "succeeds"
}

function cmdBaseline(only?: string): number {
  const wanted = only ? [asProvider(only)] : [...PROVIDERS]
  const fixtures = loadFixtures().filter((f) => !f.file.endsWith('.v2.json'))
  for (const provider of wanted) {
    const records = fixtures.filter((f) => f.provider === provider).map((f) => f.payload)
    if (records.length === 0) {
      if (only) throw new Error(`no fixtures for ${provider}`)
      continue
    }
    const parsers = registry.filter((p) => p.provider === provider)
    const baseline = buildBaseline(provider, records, parsers, new Date().toISOString())
    mkdirSync(BASELINE_DIR, { recursive: true })
    const out = join(BASELINE_DIR, `${provider}.json`)
    writeFileSync(out, JSON.stringify(baseline, null, 2) + '\n')
    console.log(
      `${out}: ${records.length} fixtures, ${Object.keys(baseline.fingerprint.paths).length} paths, ` +
        `${Object.keys(baseline.provenance).length} generation provenance map(s)`,
    )
  }
  return 0
}

function cmdCheck(file: string, target?: string): number {
  const payload = loadPayload(file)
  // target may be "<provider>" or "<provider>/<generation>". Naming the
  // generation is the sharper check: a drifted payload often no longer
  // classifies as its own generation, so we compare against the DECLARED one.
  const [explicitProvider, generation] = target ? target.split('/') : [undefined, undefined]
  const provider = resolveProvider(payload, explicitProvider)
  const baselineFile = join(BASELINE_DIR, `${provider}.json`)
  if (!existsSync(baselineFile)) throw new Error(`${baselineFile} missing — run \`drift baseline\` first`)
  const baseline = JSON.parse(readFileSync(baselineFile, 'utf8')) as Baseline
  const findings = generation
    ? diffAgainstGeneration(baseline, generation, payload)
    : diffAgainstBaseline(baseline, payload)
  console.log(renderFindings(findings))
  return findings.some((f) => f.severity === 'high') ? 1 : 0
}

function cmdReplay(): number {
  const rows = replayAll(registry, loadFixtures())
  console.log(renderCoverageReport(rows))
  return rows.some((r) => r.status === 'failed') ? 1 : 0
}

function cmdMutate(file: string, explicit?: string): number {
  const payload = loadPayload(file)
  const provider = resolveProvider(payload, explicit)
  const mutation = mutations[provider]
  if (!mutation) throw new Error(`no mutation defined for ${provider}`)
  const mutated = mutation(payload)
  const stem = basename(file).replace(/\.batchexecute\.txt$|\.sse\.txt$|\.json$/, '')
  const out = join(dirname(file), `${stem}.v2.json`)
  writeFileSync(out, JSON.stringify(mutated, null, 2) + '\n')
  console.log(`${out}: a field moved / a key renamed — and nothing threw.`)
  return 0
}

function cmdReconcile(file: string): number {
  const deliveries = JSON.parse(readFileSync(file, 'utf8')) as Delivery[]
  const result = reconcile(deliveries)
  console.log(renderReconcileReport(result))
  // exit 1 if any event has an unresolved conflict — a number we can't trust
  return result.events.some((e) => e.conflicts.some((c) => !c.resolvedByAuthority)) ? 1 : 0
}

function main(): number {
  const [cmd, ...rest] = process.argv.slice(2)
  switch (cmd) {
    case 'parse':
      if (!rest[0]) throw new Error('parse: missing <file>')
      return cmdParse(rest[0], rest[1])
    case 'baseline':
      return cmdBaseline(rest[0])
    case 'check':
      if (!rest[0]) throw new Error('check: missing <file>')
      return cmdCheck(rest[0], rest[1])
    case 'replay':
      return cmdReplay()
    case 'mutate':
      if (!rest[0]) throw new Error('mutate: missing <file>')
      return cmdMutate(rest[0], rest[1])
    case 'reconcile':
      if (!rest[0]) throw new Error('reconcile: missing <deliveries.json>')
      return cmdReconcile(rest[0])
    default:
      console.log(USAGE)
      return cmd ? 1 : 0
  }
}

try {
  process.exitCode = main()
} catch (err) {
  console.error(`error: ${err instanceof Error ? err.message : String(err)}`)
  process.exitCode = 2
}

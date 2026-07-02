import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { mutateChatgptV1ToV2, mutateClaudeV1ToV2, mutateGeminiV1ToV2 } from '../src/mutate'
import { buildBaseline, diffAgainstBaseline, diffAgainstGeneration } from '../src/drift'
import { chatgptParsers } from '../src/parsers/chatgpt'
import { claudeParsers } from '../src/parsers/claude'
import { geminiParsers } from '../src/parsers/gemini'
import { loadBatchexecuteFixture } from '../src/batchexecute'

const AT = '2026-07-02T00:00:00.000Z'
const chatgptV1 = () => JSON.parse(readFileSync('fixtures/chatgpt/api-chat-v1.json', 'utf8'))
const claudeConv = () => JSON.parse(readFileSync('fixtures/claude/web-chat-v1.json', 'utf8'))
const geminiRec = () => loadBatchexecuteFixture(readFileSync('fixtures/gemini/web-chat-v1.batchexecute.txt', 'utf8'))

const highPaths = (findings: ReturnType<typeof diffAgainstBaseline>) =>
  findings.filter((f) => f.severity === 'high').map((f) => f.path)

describe('mutate is pure and deterministic', () => {
  it('does not touch the input and repeats identically', () => {
    const input = chatgptV1()
    const snapshot = structuredClone(input)
    const a = mutateChatgptV1ToV2(input)
    const b = mutateChatgptV1ToV2(input)
    expect(input).toEqual(snapshot) // input untouched
    expect(a).toEqual(b) // deterministic
  })

  it('throws on inputs of the wrong shape', () => {
    expect(() => mutateChatgptV1ToV2({ response: {} })).toThrow()
    expect(() => mutateClaudeV1ToV2({ response: {} })).toThrow()
    expect(() => mutateGeminiV1ToV2({ response: [] })).toThrow()
  })
})

describe('mutation -> drift is caught (the demo, guarded)', () => {
  it('chatgpt: moved usage trips HIGH on both token paths', () => {
    const baseline = buildBaseline('chatgpt', [chatgptV1()], chatgptParsers, AT)
    const findings = diffAgainstBaseline(baseline, mutateChatgptV1ToV2(chatgptV1()))
    expect(highPaths(findings)).toEqual(
      expect.arrayContaining([
        '$.response.message.metadata.usage.input_tokens',
        '$.response.message.metadata.usage.output_tokens',
      ]),
    )
  })

  it('claude: renamed chat_messages trips HIGH on the response-text path (generation-targeted)', () => {
    // Two claude formats share a provider; only the per-generation baseline
    // keeps the conversation path above the presence threshold.
    const baseline = buildBaseline('claude', [claudeConv(), loadClaudeStream()], claudeParsers, AT)
    const findings = diffAgainstGeneration(baseline, 'v1-conversation', mutateClaudeV1ToV2(claudeConv()))
    expect(highPaths(findings)).toContain('$.response.chat_messages[1].content[*].text')
    // per-provider diff would miss it (diluted below threshold)
    expect(highPaths(diffAgainstBaseline(baseline, mutateClaudeV1ToV2(claudeConv())))).not.toContain(
      '$.response.chat_messages[1].content[*].text',
    )
  })

  it('gemini: a positional reindex trips a single clean HIGH', () => {
    const baseline = buildBaseline('gemini', [geminiRec()], geminiParsers, AT)
    const findings = diffAgainstBaseline(baseline, mutateGeminiV1ToV2(geminiRec()))
    expect(highPaths(findings)).toEqual(['$.response[4][0][1][0]'])
  })
})

// claude stream fixture, loaded the same way replay/cli do.
import { loadSseFixture } from '../src/sse'
function loadClaudeStream(): unknown {
  return loadSseFixture(readFileSync('fixtures/claude/web-chat-v1.sse.txt', 'utf8'))
}

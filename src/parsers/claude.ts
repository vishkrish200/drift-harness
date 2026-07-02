import type { ProviderParser } from '../schema'

// Awaiting captured fixtures (CLAUDE.md: fixtures are captured manually and
// committed; we do not fabricate "real" payloads for providers we haven't
// captured). The machinery is provider-agnostic — when claude fixtures land,
// mirror parsers/chatgpt.ts: declare FieldPaths + fingerprintPaths, implement
// the same lenient parse contract, and spread into parsers/index.ts.
export const claudeParsers: ProviderParser[] = []

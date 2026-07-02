import type { Provider, ProviderParser } from '../schema'
import { chatgptParsers } from './chatgpt'
import { claudeParsers } from './claude'
import { geminiParsers } from './gemini'

export const registry: ProviderParser[] = [
  ...chatgptParsers,
  ...claudeParsers,
  ...geminiParsers,
]

export function parsersFor(provider: Provider): ProviderParser[] {
  return registry.filter((p) => p.provider === provider)
}

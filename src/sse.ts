// Some fixtures are captured as token-by-token SSE streams (.sse.txt).
// Reassemble them into ONE record before parsing — parsers never see deltas.

import { isDeltaV1Stream, reassembleDeltaV1 } from './delta-sse'

/**
 * Split an SSE stream into JSON frames:
 * - Only `data: ` lines matter; ignore `event:`, `id:`, comments (`:`), blanks.
 * - Skip the `[DONE]` sentinel and any non-JSON data line.
 */
export function parseSseStream(text: string): unknown[] {
  const frames: unknown[] = []
  for (const line of text.split('\n')) {
    if (!line.startsWith('data:')) continue
    const data = line.slice('data:'.length).trim()
    if (data === '' || data === '[DONE]') continue
    try {
      frames.push(JSON.parse(data))
    } catch {
      // Non-JSON data line — skip.
    }
  }
  return frames
}

/**
 * Deep-merge frames in stream order into a single record. Later frames win on
 * conflicts; objects merge recursively; arrays and scalars replace wholesale.
 * (ChatGPT-style streams send growing message snapshots, so this equals the
 * final complete frame while staying provider-agnostic.)
 */
export function reassemble(frames: unknown[]): unknown {
  return frames.reduce((acc, frame) => deepMerge(acc, frame), undefined as unknown)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function deepMerge(base: unknown, next: unknown): unknown {
  if (isPlainObject(base) && isPlainObject(next)) {
    const merged: Record<string, unknown> = { ...base }
    for (const key of Object.keys(next)) {
      merged[key] = deepMerge(base[key], next[key])
    }
    return merged
  }
  // Arrays and scalars (and any type mismatch) replace wholesale.
  return next
}

function isPlainObjectFrame(frame: unknown): frame is Record<string, unknown> {
  return typeof frame === 'object' && frame !== null && !Array.isArray(frame)
}

/**
 * Claude's SSE is DELTA-based (text arrives in content_block_delta frames),
 * unlike ChatGPT's snapshot streams, so the generic deep-merge would keep
 * only the last delta. Reconstruct the at-rest message shape explicitly:
 * - base: the message_start frame's data object (message, etc).
 * - content: the content_block_start frame's content_block, with .text set
 *   to the concatenation (in stream order) of every content_block_delta
 *   frame's delta.text where delta.type === 'text_delta', and .stop_timestamp
 *   set from the content_block_stop frame (if present).
 * - message.stop_reason: from the message_delta frame's delta.stop_reason
 *   (if present).
 * conversation_ready, message_limit, and message_stop frames are ignored.
 *
 * ponytail: single text block assumed (index ignored); multi-block/thinking
 * support when a fixture demands it.
 */
export function assembleClaudeStream(frames: unknown[]): unknown {
  const messageStart = frames.find(
    (f): f is Record<string, unknown> => isPlainObjectFrame(f) && f.type === 'message_start',
  )
  const base = structuredClone(messageStart ?? {}) as Record<string, unknown>

  const contentBlockStart = frames.find(
    (f): f is Record<string, unknown> => isPlainObjectFrame(f) && f.type === 'content_block_start',
  )
  const contentBlock = structuredClone(
    (contentBlockStart?.content_block as Record<string, unknown> | undefined) ?? {
      type: 'text',
      text: '',
    },
  ) as Record<string, unknown>

  let text = ''
  for (const frame of frames) {
    if (!isPlainObjectFrame(frame) || frame.type !== 'content_block_delta') continue
    const delta = frame.delta
    if (isPlainObjectFrame(delta) && delta.type === 'text_delta' && typeof delta.text === 'string') {
      text += delta.text
    }
  }
  contentBlock.text = text

  const contentBlockStop = frames.find(
    (f): f is Record<string, unknown> => isPlainObjectFrame(f) && f.type === 'content_block_stop',
  )
  if (contentBlockStop && contentBlockStop.stop_timestamp !== undefined) {
    contentBlock.stop_timestamp = contentBlockStop.stop_timestamp
  }

  const message = isPlainObjectFrame(base.message) ? base.message : {}
  message.content = [contentBlock]

  const messageDelta = frames.find(
    (f): f is Record<string, unknown> => isPlainObjectFrame(f) && f.type === 'message_delta',
  )
  if (messageDelta && isPlainObjectFrame(messageDelta.delta) && messageDelta.delta.stop_reason !== undefined) {
    message.stop_reason = messageDelta.delta.stop_reason
  }

  base.message = message
  return base
}

/**
 * Capture-envelope convention: an SSE capture carries only the response
 * stream, so the loadable record is `{ response: <reconstructed message> }`.
 * Structural sniffing decides how to reconstruct: ChatGPT's modern web stream
 * is an op log (delta_encoding v1, leads with "v1"); Claude's frames are
 * delta-based (message_start present); the older ChatGPT/API streams are
 * growing snapshots (generic deep-merge suffices).
 */
export function loadSseFixture(text: string): unknown {
  const frames = parseSseStream(text)
  if (isDeltaV1Stream(frames)) {
    return { response: reassembleDeltaV1(frames) }
  }
  const isClaudeStream = frames.some((f) => isPlainObjectFrame(f) && f.type === 'message_start')
  if (isClaudeStream) {
    return { response: assembleClaudeStream(frames) }
  }
  return { response: reassemble(frames) }
}

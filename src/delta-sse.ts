// ChatGPT's modern web stream is OpenAI's `delta_encoding: "v1"` — not growing
// snapshots (the older format reassemble() handles) but an operation log:
//
//   "v1"                                     version marker (first frame)
//   {type:"..."}                             out-of-band control events (ignore)
//   {p:"", o:"add", v:{...}, c:0}            set the document root
//   {v:{...}, c:N}                           bare frame: repeat the LAST op at
//                                            the LAST path (root add -> replace;
//                                            a string append -> append a token)
//   {o:"patch", v:[{p,o,v}, ...]}            a batch of ops applied to the doc
//   [DONE]
//
// Reassemble the op log into the final document, then the parser reads it like
// any other record. The single-token reply in our fixture arrives as a
// patch/append; a longer reply would stream as bare {v:"tok"} continuations of
// an append op — both handled by the last-op rule.

function isFrameObject(frame: unknown): frame is Record<string, unknown> {
  return typeof frame === 'object' && frame !== null && !Array.isArray(frame)
}

/** True when the stream is delta_encoding v1 (its version marker leads). */
export function isDeltaV1Stream(frames: unknown[]): boolean {
  return frames[0] === 'v1'
}

/** RFC6901-ish JSON pointer -> segments. "" -> []. Numeric parts stay strings;
 *  the setter decides array vs object by the current container. */
function pointerSegments(pointer: string): string[] {
  if (pointer === '') return []
  return pointer
    .split('/')
    .slice(1) // leading "" before the first "/"
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'))
}

/** Apply one op to `doc`, returning the (possibly replaced) document root. */
function applyOp(doc: unknown, op: string, pointer: string, value: unknown): unknown {
  const segs = pointerSegments(pointer)
  if (segs.length === 0) {
    // Root op. add/replace set the whole document; append concatenates onto it.
    if (op === 'append' && typeof doc === 'string' && typeof value === 'string') return doc + value
    return value
  }

  // Walk to the parent of the target segment, then mutate in place.
  let node: any = doc
  for (let i = 0; i < segs.length - 1; i++) {
    const key = segs[i] as string
    node = node[key]
    if (node === undefined || node === null) return doc // path absent: skip silently
  }
  const last = segs[segs.length - 1] as string

  switch (op) {
    case 'append':
      if (typeof node[last] === 'string' && typeof value === 'string') node[last] += value
      else if (Array.isArray(node[last])) node[last].push(value)
      else node[last] = value
      break
    case 'remove':
      if (Array.isArray(node) && /^\d+$/.test(last)) node.splice(Number(last), 1)
      else delete node[last]
      break
    case 'add':
    case 'replace':
    default:
      node[last] = value
      break
  }
  return doc
}

/**
 * Reassemble a delta_encoding v1 op log into its final document. Tracks the
 * last (op, path) so bare `{v}` continuation frames apply correctly.
 */
export function reassembleDeltaV1(frames: unknown[]): unknown {
  let doc: unknown = undefined
  let lastOp = 'add'
  let lastPath = ''

  for (const frame of frames) {
    if (frame === 'v1') continue
    if (!isFrameObject(frame)) continue
    if (typeof frame.type === 'string') continue // control event, not a doc op
    if (!('v' in frame) && frame.o !== 'patch') continue

    if (frame.o === 'patch' && Array.isArray(frame.v)) {
      for (const sub of frame.v) {
        if (!isFrameObject(sub)) continue
        const p = typeof sub.p === 'string' ? sub.p : ''
        const o = typeof sub.o === 'string' ? sub.o : 'add'
        doc = applyOp(doc, o, p, sub.v)
        lastOp = o
        lastPath = p
      }
      continue
    }

    if (typeof frame.o === 'string' && typeof frame.p === 'string') {
      doc = applyOp(doc, frame.o, frame.p, frame.v)
      lastOp = frame.o
      lastPath = frame.p
    } else {
      // Bare {v}: repeat the last op at the last path.
      doc = applyOp(doc, lastOp, lastPath, frame.v)
    }
  }

  return doc
}

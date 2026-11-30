// Reads and rewrites the root tag of one tuning XML. Only called on XML that already passed
// `validateTuningXmlFiles` (no DTD, namespaces or processing instructions), so a scan of the first tag is enough.

export interface TuningRootAttr {
  value: string
  /** Offsets of the raw value between its quotes. */
  start: number
  end: number
}

export interface TuningRoot {
  tag: string
  attrs: ReadonlyMap<string, TuningRootAttr>
  /** Offset of the `>` or `/>` that closes the root's start tag. */
  closeAt: number
}

const WS = /^[ \t\r\n]*/
const XML_DECL = /^<\?xml[ \t\r\n][\s\S]*?\?>/
const NAME = /^[A-Za-z_][A-Za-z0-9_.-]*/
const EQ = /^[ \t\r\n]*=[ \t\r\n]*/

/**
 * The root start tag with its attributes, or a reason it cannot be trusted. Attribute values are kept raw: a value
 * holding `&` is refused rather than decoded, so what is checked is exactly what the game reads.
 */
export function readTuningRoot(xml: string): { ok: true; root: TuningRoot } | { ok: false; reason: string } {
  let i = XML_DECL.exec(xml)?.[0].length ?? 0
  for (;;) {
    i += WS.exec(xml.slice(i))![0].length
    if (!xml.startsWith('<!--', i)) break
    const end = xml.indexOf('-->', i + 4)
    if (end === -1) return { ok: false, reason: 'a comment before the root is never closed' }
    i = end + 3
  }
  if (xml[i] !== '<') return { ok: false, reason: 'the file does not start with a root tag' }
  i += 1
  const tag = NAME.exec(xml.slice(i, i + 64))?.[0]
  if (tag === undefined) return { ok: false, reason: 'the root tag has no name' }
  i += tag.length

  const attrs = new Map<string, TuningRootAttr>()
  for (;;) {
    const ws = WS.exec(xml.slice(i))![0].length
    i += ws
    if (xml[i] === '>' || (xml[i] === '/' && xml[i + 1] === '>')) return { ok: true, root: { tag, attrs, closeAt: i } }
    const name = NAME.exec(xml.slice(i, i + 64))?.[0]
    if (name === undefined || ws === 0) return { ok: false, reason: 'the root tag is not well formed' }
    if (attrs.has(name)) return { ok: false, reason: `the root tag has ${name}= twice` }
    i += name.length
    const eq = EQ.exec(xml.slice(i, i + 64))
    if (eq === null) return { ok: false, reason: `the root attribute ${name} has no value` }
    i += eq[0].length
    const quote = xml[i]
    if (quote !== '"' && quote !== "'") return { ok: false, reason: `the root attribute ${name} is not quoted` }
    const start = i + 1
    const end = xml.indexOf(quote, start)
    if (end === -1) return { ok: false, reason: `the root attribute ${name} is never closed` }
    const value = xml.slice(start, end)
    if (value.includes('&') || value.includes('<')) return { ok: false, reason: `the root attribute ${name} holds & or <` }
    attrs.set(name, { value, start, end })
    i = end + 1
  }
}

/** The XML with the root's `s=` set to `instance` in decimal: replaced when present, added when not. */
export function setRootInstance(xml: string, root: TuningRoot, instance: bigint): string {
  const decimal = instance.toString(10)
  const s = root.attrs.get('s')
  if (s !== undefined) return `${xml.slice(0, s.start)}${decimal}${xml.slice(s.end)}`
  const before = xml.slice(0, root.closeAt).replace(/[ \t\r\n]+$/, '')
  const after = xml.slice(root.closeAt)
  return `${before} s="${decimal}"${after.startsWith('/') ? ' ' : ''}${after}`
}

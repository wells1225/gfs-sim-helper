/** PR 14 (unit C, Fable): the web addresses the app may open. Stubs until then. */

const MAX_LENGTH = 300

const IPV4_HOST = /^\d{1,3}(?:\.\d{1,3}){3}$/

/** Whitespace, control characters and invisible format characters (bidi overrides, zero-width marks). */
const HIDDEN_CHARACTER = /[\s\p{Cc}\p{Cf}\p{Z}]/u

/** As typed: the scheme, two slashes, then the host part up to the first '/', '?' or '#'. */
const TYPED_SHAPE = /^https:\/\/([^/?#]+)/i

/** In the typed host part these mean a port, a user or password, an IPv6 address, or an encoded host. */
const NOT_IN_TYPED_HOST = /[:@[\]%\\]/

/** Two or more labels of a-z, 0-9 and inner hyphens, joined by single dots. */
const DOTTED_NAME = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/

/**
 * https only, no user or password, no written port (not even :443), a host name with a dot (no IP address, no
 * localhost), no whitespace or hidden characters, 300 characters at most both as typed and once normalized.
 *
 * The typed text is checked first because the URL parser quietly repairs things: it drops tabs and line ends, turns
 * '\' into '/', forgives missing slashes and hides the usual port. The parsed result is then checked as well, so the
 * address that opens is one both readings agree on.
 */
export function safeWebLink(text: string): { url: string; host: string } | null {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_LENGTH) return null
  if (HIDDEN_CHARACTER.test(trimmed) || trimmed.includes('\\')) return null
  const typed = TYPED_SHAPE.exec(trimmed)
  if (typed === null) return null
  const typedHost = typed[1]
  if (typedHost === undefined || NOT_IN_TYPED_HOST.test(typedHost)) return null

  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:') return null
  if (parsed.username !== '' || parsed.password !== '' || parsed.port !== '') return null
  const host = parsed.hostname
  if (host !== host.toLowerCase() || parsed.host !== host) return null
  if (!DOTTED_NAME.test(host) || IPV4_HOST.test(host)) return null
  const lastLabel = host.slice(host.lastIndexOf('.') + 1)
  if (!/[a-z]/.test(lastLabel)) return null
  if (host === 'localhost' || host.endsWith('.localhost')) return null

  const url = parsed.toString()
  if (url.length > MAX_LENGTH) return null
  if (!url.startsWith(`https://${host}/`)) return null
  return { url, host }
}

/** https://www.curseforge.com/projects/<addonId>, built from a number. */
export function curseForgePage(_addonId: number): string {
  throw new Error('not implemented: curseForgePage')
}

/** 'usual' for curseforge.com, patreon.com, modthesims.info and their subdomains, else 'not-usual'. */
export function placeOf(_host: string): 'usual' | 'not-usual' {
  throw new Error('not implemented: placeOf')
}

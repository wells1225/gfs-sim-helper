// The web addresses the app may open: what safeWebLink lets through and what it turns away.

import { describe, expect, it } from 'vitest'
import { safeWebLink } from './links.ts'

const BASE = 'https://example.com/' // 20 characters

describe('safeWebLink lets a plain https address through', () => {
  it('gives back the normalized url and the host', () => {
    expect(safeWebLink('https://www.curseforge.com/projects/1?from=her-list#top')).toEqual({
      url: 'https://www.curseforge.com/projects/1?from=her-list#top',
      host: 'www.curseforge.com'
    })
    expect(safeWebLink('https://example.com')).toEqual({ url: 'https://example.com/', host: 'example.com' })
  })

  it('takes an upper-case scheme and host, and gives them back lower-case', () => {
    expect(safeWebLink('HTTPS://Example.COM/Path')).toEqual({ url: 'https://example.com/Path', host: 'example.com' })
  })

  it('trims spaces and line ends around the address', () => {
    expect(safeWebLink('  https://example.com/a \n')).toEqual({ url: 'https://example.com/a', host: 'example.com' })
  })

  it('allows @, : and % after the host', () => {
    expect(safeWebLink('https://example.com/@maker/file:2?at=10:30&p=%20x#a@b:1')).toEqual({
      url: 'https://example.com/@maker/file:2?at=10:30&p=%20x#a@b:1',
      host: 'example.com'
    })
    expect(safeWebLink('https://example.com?next=a@b:443')?.host).toBe('example.com')
    expect(safeWebLink('https://example.com#a@b:443')?.host).toBe('example.com')
  })

  it('takes a punycode host and digits or hyphens in labels', () => {
    expect(safeWebLink('https://xn--bcher-kva.example/')?.host).toBe('xn--bcher-kva.example')
    expect(safeWebLink('https://mods-4.example2.com/')?.host).toBe('mods-4.example2.com')
  })
})

describe('safeWebLink turns away anything that is not plain https', () => {
  it.each([
    'http://example.com/',
    'HTTP://example.com/',
    'ftp://example.com/',
    'file:///C:/Users/her/x.html',
    'javascript:alert(1)',
    'data:text/html,hi',
    'ms-settings:privacy',
    'example.com',
    '//example.com/',
    ''
  ])('refuses %j', (text) => {
    expect(safeWebLink(text)).toBeNull()
  })

  it('refuses text that is not a string', () => {
    expect(safeWebLink(undefined as unknown as string)).toBeNull()
    expect(safeWebLink(null as unknown as string)).toBeNull()
    expect(safeWebLink(42 as unknown as string)).toBeNull()
    expect(safeWebLink({ toString: () => BASE } as unknown as string)).toBeNull()
  })

  it.each([
    'https:example.com',
    'https:/example.com',
    'https:///example.com',
    'https:\\\\example.com',
    'https://example.com\\path',
    'https://evil.example\\@good.example/',
    'https://'
  ])('refuses a shape the parser would quietly repair: %j', (text) => {
    expect(safeWebLink(text)).toBeNull()
  })
})

describe('safeWebLink turns away a user, a password or a port', () => {
  it.each([
    'https://user@example.com/',
    'https://user:pass@example.com/',
    'https://:pass@example.com/',
    'https://@example.com/',
    'https://good.example@evil.example/'
  ])('refuses a user or password: %j', (text) => {
    expect(safeWebLink(text)).toBeNull()
  })

  it.each([
    'https://example.com:443/path',
    'https://example.com:443',
    'https://example.com:0443/',
    'https://example.com:8443/',
    'https://example.com:80/',
    'https://example.com:/',
    'https://example.com:',
    'https://example.com:443?x=1',
    'https://example.com:#top'
  ])('refuses a written port, the usual one included: %j', (text) => {
    expect(safeWebLink(text)).toBeNull()
  })
})

describe('safeWebLink turns away hosts that are not a dotted name', () => {
  it.each([
    'https://127.0.0.1/',
    'https://192.168.1.10/x',
    'https://2130706433/',
    'https://0x7f000001/',
    'https://017700000001/',
    'https://0x7f.1/',
    'https://127.1/',
    'https://0177.0.0.1/',
    'https://127\u30020\u30020\u30021/',
    'https://1.2.3.4.5/',
    'https://example.123/'
  ])('refuses an IPv4 address however it is written: %j', (text) => {
    expect(safeWebLink(text)).toBeNull()
  })

  it.each(['https://[::1]/', 'https://[2001:db8::1]/x', 'https://[::ffff:127.0.0.1]/', 'https://[::1]:443/'])(
    'refuses an IPv6 address: %j',
    (text) => {
      expect(safeWebLink(text)).toBeNull()
    }
  )

  it.each([
    'https://localhost/',
    'https://LOCALHOST/',
    'https://foo.localhost/',
    'https://localhost./',
    'https://intranet/',
    'https://example.com./',
    'https://.example.com/',
    'https://example..com/',
    'https://%65xample.com/',
    'https://example%2Ecom/',
    'https://exa_mple.com/'
  ])('refuses localhost, one-label names and odd host spellings: %j', (text) => {
    expect(safeWebLink(text)).toBeNull()
  })
})

describe('safeWebLink turns away hidden characters', () => {
  it.each([
    ['a tab in the host', 'https://exa\tmple.com/'],
    ['a line feed in the host', 'https://exa\nmple.com/'],
    ['a carriage return in the path', 'https://example.com/a\rb'],
    ['a tab in the scheme', 'ht\ttps://example.com/'],
    ['a space in the path', 'https://example.com/a b'],
    ['a space in the host', 'https://example .com/'],
    ['a NUL', 'https://example.com/a\u0000b'],
    ['a DEL', 'https://example.com/a\u007fb'],
    ['a C1 control', 'https://example.com/a\u0085b'],
    ['a no-break space', 'https://example.com/a\u00a0b'],
    ['a right-to-left override', 'https://example.com/\u202egpj.exe'],
    ['a zero-width space', 'https://example.com/a\u200bb'],
    ['a zero-width joiner in the host', 'https://exam\u200dple.com/'],
    ['a byte order mark inside', 'https://example.com/a\ufeffb']
  ])('refuses %s', (_what, text) => {
    expect(safeWebLink(text)).toBeNull()
  })
})

describe('safeWebLink keeps to 300 characters', () => {
  it('takes exactly 300 and refuses 301', () => {
    const at300 = BASE + 'a'.repeat(280)
    expect(at300).toHaveLength(300)
    expect(safeWebLink(at300)).toEqual({ url: at300, host: 'example.com' })
    expect(safeWebLink(at300 + 'a')).toBeNull()
  })

  it('counts the address after trimming', () => {
    const at300 = BASE + 'a'.repeat(280)
    expect(safeWebLink(`   ${at300}   `)?.url).toBe(at300)
  })

  it('refuses a short address that grows past 300 once normalized', () => {
    const short = BASE + '\u00e9'.repeat(100) // 120 characters typed, 620 once percent-encoded
    expect(short).toHaveLength(120)
    expect(new URL(short).toString().length).toBeGreaterThan(300)
    expect(safeWebLink(short)).toBeNull()
  })

  it('still takes a short address with a few letters that get percent-encoded', () => {
    expect(safeWebLink(BASE + 'caf\u00e9')).toEqual({ url: BASE + 'caf%C3%A9', host: 'example.com' })
  })
})

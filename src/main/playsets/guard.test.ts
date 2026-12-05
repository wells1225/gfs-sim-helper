// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { CORE_CAPS } from '../../shared/corebundle.ts'
import {
  isPlaySetsRequest,
  isValidPlaySetName,
  refusalBeforeChange,
  type PlaySetGuardDeps,
  type PlaySetsChannel
} from './guard.ts'

const FOLDER = 'C:\\Users\\Lila\\Documents\\Electronic Arts\\The Sims 4'

function baseDeps(overrides: Partial<PlaySetGuardDeps> = {}): PlaySetGuardDeps {
  return {
    channel: 'playsets:switch',
    ready: true,
    isRecovering: async () => false,
    isFiftyFiftyRunning: async () => false,
    scan: { id: '20261205-120000-ab12', folder: { path: FOLDER } },
    savedFolderPath: FOLDER,
    ...overrides
  }
}

describe('isValidPlaySetName', () => {
  it('accepts trimmed names of length 1..maxSetNameChars without control chars or path separators', () => {
    expect(isValidPlaySetName('A')).toBe(true)
    expect(isValidPlaySetName('  Cozy Legacy  ')).toBe(true)
    expect(isValidPlaySetName('x'.repeat(CORE_CAPS.maxSetNameChars))).toBe(true)
    expect(isValidPlaySetName(`  ${'x'.repeat(CORE_CAPS.maxSetNameChars)}  `)).toBe(true)
  })

  it('rejects empty, whitespace-only, overlong, non-string, control chars, and path separators', () => {
    expect(isValidPlaySetName('')).toBe(false)
    expect(isValidPlaySetName('   ')).toBe(false)
    expect(isValidPlaySetName('x'.repeat(CORE_CAPS.maxSetNameChars + 1))).toBe(false)
    expect(isValidPlaySetName(null)).toBe(false)
    expect(isValidPlaySetName(undefined)).toBe(false)
    expect(isValidPlaySetName(123)).toBe(false)
    expect(isValidPlaySetName('bad/name')).toBe(false)
    expect(isValidPlaySetName('bad\\name')).toBe(false)
    expect(isValidPlaySetName('bad\x00name')).toBe(false)
    expect(isValidPlaySetName('bad\nname')).toBe(false)
    expect(isValidPlaySetName('bad\tname')).toBe(false)
    expect(isValidPlaySetName('bad\x1fname')).toBe(false)
    expect(isValidPlaySetName('bad\x7fname')).toBe(false)
  })
})

describe('isPlaySetsRequest', () => {
  it('accepts valid shapes for every playsets channel', () => {
    expect(isPlaySetsRequest('playsets:state', undefined)).toBe(true)
    expect(isPlaySetsRequest('playsets:state', null)).toBe(true)
    expect(isPlaySetsRequest('playsets:preview', { scanId: 'scan-1', setId: 'set-1' })).toBe(true)
    expect(isPlaySetsRequest('playsets:save', { scanId: 'scan-1', name: 'Cozy Build' })).toBe(true)
    expect(
      isPlaySetsRequest('playsets:save', { scanId: 'scan-1', name: 'Cozy Build', replaceId: 'set-1' })
    ).toBe(true)
    expect(isPlaySetsRequest('playsets:rename', { setId: 'set-1', name: 'New Name' })).toBe(true)
    expect(isPlaySetsRequest('playsets:delete', { setId: 'set-1' })).toBe(true)
    expect(isPlaySetsRequest('playsets:switch', { scanId: 'scan-1', setId: 'set-1' })).toBe(true)
    expect(isPlaySetsRequest('playsets:restore-all', { scanId: 'scan-1' })).toBe(true)
    expect(isPlaySetsRequest('playsets:mods-off', { scanId: 'scan-1' })).toBe(true)
    expect(isPlaySetsRequest('playsets:mods-on', { scanId: 'scan-1' })).toBe(true)
  })

  it('rejects extra keys, missing keys, unsafe ids, and invalid optional replaceId', () => {
    expect(isPlaySetsRequest('playsets:state', {})).toBe(false)
    expect(isPlaySetsRequest('playsets:switch', { scanId: 'scan-1' })).toBe(false)
    expect(isPlaySetsRequest('playsets:switch', { scanId: 'scan-1', setId: 'set-1', extra: 1 })).toBe(false)
    expect(isPlaySetsRequest('playsets:switch', { scanId: '../escape', setId: 'set-1' })).toBe(false)
    expect(isPlaySetsRequest('playsets:switch', { scanId: 'scan-1', setId: '' })).toBe(false)
    expect(isPlaySetsRequest('playsets:save', { scanId: 'scan-1', name: 'Ok', replaceId: undefined })).toBe(false)
    expect(isPlaySetsRequest('playsets:save', { scanId: 'scan-1', name: 'Ok', replaceId: null })).toBe(false)
    expect(isPlaySetsRequest('playsets:save', { scanId: 'scan-1', name: 'Ok', replaceId: '' })).toBe(false)
    expect(isPlaySetsRequest('playsets:save', { scanId: 'scan-1', name: 'bad/name' })).toBe(false)
    expect(isPlaySetsRequest('playsets:delete', { setId: 'a/b' })).toBe(false)
    expect(isPlaySetsRequest('playsets:unknown' as PlaySetsChannel, { scanId: 'scan-1' })).toBe(false)
  })

  it('rejects non-plain objects, getters, symbol keys, non-enumerable props, and hostile proxies', () => {
    expect(isPlaySetsRequest('playsets:delete', ['set-1'])).toBe(false)
    expect(isPlaySetsRequest('playsets:delete', Object.assign(Object.create(null), { setId: 'set-1' }))).toBe(false)
    class Custom {
      setId = 'set-1'
    }
    expect(isPlaySetsRequest('playsets:delete', new Custom())).toBe(false)

    const withGetter = {}
    Object.defineProperty(withGetter, 'setId', {
      enumerable: true,
      get() {
        return 'set-1'
      }
    })
    expect(isPlaySetsRequest('playsets:delete', withGetter)).toBe(false)

    const withNonEnum = {}
    Object.defineProperty(withNonEnum, 'setId', {
      enumerable: false,
      value: 'set-1'
    })
    expect(isPlaySetsRequest('playsets:delete', withNonEnum)).toBe(false)

    const withSymbol = { setId: 'set-1', [Symbol('hidden')]: true }
    expect(isPlaySetsRequest('playsets:delete', withSymbol)).toBe(false)

    const throwingProxy = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('trap boom')
        }
      }
    )
    expect(isPlaySetsRequest('playsets:delete', throwingProxy)).toBe(false)
  })
})

describe('refusalBeforeChange', () => {
  it('defaults to PLAY_SETS_READY (false) when ready is omitted and refuses not-ready first', async () => {
    const isRecovering = vi.fn(async () => true)
    const isFiftyFiftyRunning = vi.fn(async () => true)
    const { ready: _omit, ...depsWithoutReady } = baseDeps({ isRecovering, isFiftyFiftyRunning })
    expect(await refusalBeforeChange(depsWithoutReady, null)).toEqual({ why: 'not-ready' })
    expect(isRecovering).not.toHaveBeenCalled()
    expect(isFiftyFiftyRunning).not.toHaveBeenCalled()
  })

  it('enforces exact refusal precedence: not-ready -> recovering -> bad-request -> fifty-fifty-running -> stale', async () => {
    const order: string[] = []
    const badReq = { bad: true }

    // 1. not-ready beats recovering, bad-request, 50/50, stale
    expect(
      await refusalBeforeChange(
        baseDeps({
          ready: false,
          isRecovering: async () => true,
          isFiftyFiftyRunning: async () => true,
          scan: null
        }),
        badReq
      )
    ).toEqual({ why: 'not-ready' })

    // 2. recovering beats bad-request, 50/50, stale
    expect(
      await refusalBeforeChange(
        baseDeps({
          isRecovering: async () => true,
          isFiftyFiftyRunning: async () => true,
          scan: null
        }),
        badReq
      )
    ).toEqual({ why: 'recovering' })

    // 3. bad-request beats 50/50 and stale (50/50 is not even called)
    const fiftySpy = vi.fn(async () => true)
    expect(
      await refusalBeforeChange(
        baseDeps({
          isFiftyFiftyRunning: fiftySpy,
          scan: null
        }),
        badReq
      )
    ).toEqual({ why: 'bad-request' })
    expect(fiftySpy).not.toHaveBeenCalled()

    // 4. fifty-fifty-running beats stale
    expect(
      await refusalBeforeChange(
        baseDeps({
          isFiftyFiftyRunning: async () => true,
          scan: null
        }),
        { scanId: '20261205-120000-ab12', setId: 'set-1' }
      )
    ).toEqual({ why: 'fifty-fifty-running' })

    // 5. scan getter is read only AFTER isRecovering and isFiftyFiftyRunning
    const deps: PlaySetGuardDeps = {
      channel: 'playsets:mods-off',
      ready: true,
      async isRecovering() {
        order.push('recovering')
        return false
      },
      async isFiftyFiftyRunning() {
        order.push('fifty-fifty')
        return false
      },
      get scan() {
        order.push('scan')
        return { id: '20261205-120000-ab12', folder: { path: FOLDER } }
      },
      savedFolderPath: FOLDER
    }
    expect(await refusalBeforeChange(deps, { scanId: '20261205-120000-ab12' })).toBeNull()
    expect(order).toEqual(['recovering', 'fifty-fifty', 'scan'])
  })

  it('fails closed when isRecovering or isFiftyFiftyRunning throws or returns a non-false value', async () => {
    const req = { scanId: '20261205-120000-ab12', setId: 'set-1' }

    expect(
      await refusalBeforeChange(
        baseDeps({
          isRecovering: async () => {
            throw new Error('boom')
          }
        }),
        req
      )
    ).toEqual({ why: 'recovering' })

    expect(
      await refusalBeforeChange(
        baseDeps({
          isRecovering: async () => undefined as unknown as boolean
        }),
        req
      )
    ).toEqual({ why: 'recovering' })

    expect(
      await refusalBeforeChange(
        baseDeps({
          isFiftyFiftyRunning: async () => {
            throw new Error('boom')
          }
        }),
        req
      )
    ).toEqual({ why: 'fifty-fifty-running' })

    expect(
      await refusalBeforeChange(
        baseDeps({
          isFiftyFiftyRunning: async () => 0 as unknown as boolean
        }),
        req
      )
    ).toEqual({ why: 'fifty-fifty-running' })
  })

  it('refuses non-moving channels as bad-request', async () => {
    expect(
      await refusalBeforeChange(
        baseDeps({ channel: 'playsets:delete' as PlaySetGuardDeps['channel'] }),
        { setId: 'set-1' }
      )
    ).toEqual({ why: 'bad-request' })
  })

  it('refuses stale when scan is null, scanId mismatches, or folder path mismatches, and allows matching normalized folders', async () => {
    const req = { scanId: '20261205-120000-ab12', setId: 'set-1' }

    expect(await refusalBeforeChange(baseDeps({ scan: null }), req)).toEqual({ why: 'stale' })
    expect(
      await refusalBeforeChange(baseDeps({ scan: { id: 'other-scan', folder: { path: FOLDER } } }), req)
    ).toEqual({ why: 'stale' })
    expect(
      await refusalBeforeChange(baseDeps({ scan: { id: req.scanId, folder: { path: '' } } }), req)
    ).toEqual({ why: 'stale' })
    expect(await refusalBeforeChange(baseDeps({ savedFolderPath: null }), req)).toEqual({ why: 'stale' })
    expect(await refusalBeforeChange(baseDeps({ savedFolderPath: '' }), req)).toEqual({ why: 'stale' })
    expect(
      await refusalBeforeChange(baseDeps({ savedFolderPath: 'C:\\Users\\Lila\\OneDrive\\Documents\\Electronic Arts\\The Sims 4' }), req)
    ).toEqual({ why: 'stale' })

    // Different slash / casing / trailing slash for the same folder passes
    expect(
      await refusalBeforeChange(
        baseDeps({ savedFolderPath: 'c:/users/lila/documents/electronic arts/the sims 4/' }),
        req
      )
    ).toBeNull()
  })

  it('returns null (allowed) for all four moving channels when every check passes', async () => {
    expect(
      await refusalBeforeChange(baseDeps({ channel: 'playsets:switch' }), {
        scanId: '20261205-120000-ab12',
        setId: 'set-1'
      })
    ).toBeNull()
    expect(
      await refusalBeforeChange(baseDeps({ channel: 'playsets:restore-all' }), {
        scanId: '20261205-120000-ab12'
      })
    ).toBeNull()
    expect(
      await refusalBeforeChange(baseDeps({ channel: 'playsets:mods-off' }), {
        scanId: '20261205-120000-ab12'
      })
    ).toBeNull()
    expect(
      await refusalBeforeChange(baseDeps({ channel: 'playsets:mods-on' }), {
        scanId: '20261205-120000-ab12'
      })
    ).toBeNull()
  })
})

// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  beforePlayLastNotice,
  beforePlayNotMadeNotice,
  cloudOnlyFilesWords,
  EA_LOOKUP_UNKNOWN,
  eaLaunchErrorWords,
  matchKnownEaError,
  SAVING_BEFORE_PLAY_TEXT,
  verBackupsLine
} from './savesafety.ts'

const ALL_WORDS = {
  'cloud-only-files: 1': cloudOnlyFilesWords({ onlineOnly: 1 }),
  'cloud-only-files: 4': cloudOnlyFilesWords({ onlineOnly: 4 }),
  'ea-launch-error: 85262c58': eaLaunchErrorWords({ code: '85262c58', id: 'corrupt-marketplace-data' }),
  'ver-backups: 1 of 1': verBackupsLine({ slots: 1, slotsWithBackups: 1, newestBackupAt: null }),
  'ver-backups: 2 of 3': verBackupsLine({ slots: 3, slotsWithBackups: 2, newestBackupAt: null }),
  'before-play: made': beforePlayLastNotice({ kind: 'made', copyId: 'c1' }),
  'before-play: nothing-changed': beforePlayLastNotice({ kind: 'not-needed', why: 'nothing-changed' }),
  'before-play: made-recently': beforePlayLastNotice({ kind: 'not-needed', why: 'made-recently' }),
  'before-play: switched-off': beforePlayLastNotice({ kind: 'not-needed', why: 'switched-off' }),
  'before-play: disk-full': beforePlayLastNotice({ kind: 'not-made', why: 'disk-full' }),
  'before-play: too-big': beforePlayLastNotice({ kind: 'not-made', why: 'too-big' }),
  'before-play: game-running': beforePlayLastNotice({ kind: 'not-made', why: 'game-running' }),
  'before-play: game-state-unknown': beforePlayLastNotice({ kind: 'not-made', why: 'game-state-unknown' }),
  'before-play: no-folder': beforePlayLastNotice({ kind: 'not-made', why: 'no-folder' }),
  'before-play: error': beforePlayLastNotice({ kind: 'not-made', why: 'error' }),
  'ea-lookup: unknown': EA_LOOKUP_UNKNOWN,
  'play-button: saving': SAVING_BEFORE_PLAY_TEXT,
  'play-notice: disk-full': beforePlayNotMadeNotice('disk-full'),
  'play-notice: too-big': beforePlayNotMadeNotice('too-big'),
  'play-notice: game-running': beforePlayNotMadeNotice('game-running'),
  'play-notice: game-state-unknown': beforePlayNotMadeNotice('game-state-unknown'),
  'play-notice: no-folder': beforePlayNotMadeNotice('no-folder'),
  'play-notice: error': beforePlayNotMadeNotice('error')
}

describe('save-safety copy (§6)', () => {
  it('matches the reviewed snapshot', () => {
    expect(ALL_WORDS).toMatchSnapshot()
  })

  it('uses plain words with no developer jargon', () => {
    const texts: string[] = []
    for (const value of Object.values(ALL_WORDS)) {
      if (typeof value === 'string') texts.push(value)
      else if (value !== null) texts.push(value.title, value.detail)
    }
    for (const text of texts) {
      expect(text).not.toMatch(/\b(dbpf|bytecode|tuning|hash|journal|sha-?256|traceback|null|undefined|NaN)\b/i)
    }
  })

  it('explains Always keep on this device for cloud-only files', () => {
    const words = cloudOnlyFilesWords({ onlineOnly: 2 })
    expect(words.detail).toContain('Always keep on this device')
  })

  it('explains 85262c58 comes from the game itself even with no mods', () => {
    const words = eaLaunchErrorWords({ code: '85262c58', id: 'corrupt-marketplace-data' })
    expect(words.detail).toContain('comes from the game itself, not from your mods')
    expect(words.detail).toContain('no mods at all')
  })

  it('matches 85262c58 locally in full or colon-separated form', () => {
    expect(matchKnownEaError('85262c58')?.id).toBe('corrupt-marketplace-data')
    expect(matchKnownEaError('85262C58:29f00e76:00000000')?.id).toBe('corrupt-marketplace-data')
    expect(matchKnownEaError('   ')?.id).toBeUndefined()
    expect(matchKnownEaError('deadbeef')).toBeNull()
  })
})

// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  riskyScriptWords,
  scriptRiskStopWords,
  scriptSafetyPartialWords,
  strayProgramWords
} from './scriptsafety.ts'

const ALL_COPY = {
  'risky-script: named': riskyScriptWords({ fileName: 'loader_sample' }),
  'risky-script: unnamed': riskyScriptWords(),
  'stray-program: named': strayProgramWords({ fileName: 'stray_installer.exe' }),
  'stray-program: unnamed': strayProgramWords(),
  'partial: 1': scriptSafetyPartialWords({ skipped: 1 }),
  'partial: 3': scriptSafetyPartialWords({ skipped: 3 }),
  'play-stop: 1': scriptRiskStopWords({ count: 1 }),
  'play-stop: 2': scriptRiskStopWords({ count: 2 })
}

describe('scriptsafety copy (§6)', () => {
  it('matches the reviewed snapshot', () => {
    expect(ALL_COPY).toMatchSnapshot()
  })

  it('uses plain words: never says virus, malware, bytecode, quarantine, delete, DBPF, tuning, hash, or journal', () => {
    for (const [key, entry] of Object.entries(ALL_COPY)) {
      const text = `${entry.title} ${entry.detail}`
      expect(text, key).not.toMatch(
        /\b(virus|malware|trojan|bytecode|quarantine|delete|deleted|dbpf|tuning|hash|journal|marshal)\b/i
      )
    }
  })

  it('mentions Undo in History on every set-aside message', () => {
    for (const key of [
      'risky-script: named',
      'risky-script: unnamed',
      'stray-program: named',
      'stray-program: unnamed',
      'play-stop: 1',
      'play-stop: 2'
    ] as const) {
      expect(ALL_COPY[key].detail, key).toMatch(/undo.+History/i)
    }
  })
})

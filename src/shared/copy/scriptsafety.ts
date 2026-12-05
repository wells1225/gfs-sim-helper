import type { FindingWords } from './findings.ts'

export interface ScriptRiskStopWords extends FindingWords {
  setAsideLabel: string
  playAnywayLabel: string
}

export function riskyScriptWords(input?: { fileName?: string }): FindingWords {
  const name = input?.fileName?.trim()
  return {
    title: name ? `Check “${name}” before you play` : 'A script mod needs a closer look',
    detail:
      'This script mod can do things a mod should not need, such as starting other programs. We did not run it. Set it aside, then check with the person who made it. You can undo this anytime in History.'
  }
}

export function strayProgramWords(input?: { fileName?: string }): FindingWords {
  const name = input?.fileName?.trim()
  return {
    title: name ? `“${name}” is a program, not a mod` : 'A program file is in your mods folder',
    detail:
      'This is a program, not a mod. The game never uses it. Setting it aside is safe, and you can undo it anytime in History.'
  }
}

export function scriptSafetyPartialWords(input: { skipped: number }): FindingWords {
  const one = input.skipped === 1
  return {
    title: 'Some script mods were skipped during the safety check',
    detail: one
      ? 'One script mod was too large or took too long to check, so we left it alone to keep your check-up fast.'
      : `${input.skipped} script mods were too large or took too long to check, so we left them alone to keep your check-up fast.`
  }
}

export function scriptRiskStopWords(input: { count: number }): ScriptRiskStopWords {
  const one = input.count === 1
  return {
    title: one
      ? 'A script mod needs a closer look before you play'
      : `${input.count} script mods need a closer look before you play`,
    detail: one
      ? 'This script mod can do things a mod should not need, such as starting other programs. We did not run it. You can set it aside now (and undo it anytime in History), or play anyway.'
      : 'These script mods can do things a mod should not need, such as starting other programs. We did not run them. You can set them aside now (and undo it anytime in History), or play anyway.',
    setAsideLabel: 'Set these aside',
    playAnywayLabel: 'Play anyway'
  }
}
